import React, { useEffect, useMemo, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpDown,
  Check,
  Code2,
  Copy,
  Eraser,
  Eye,
  FileText,
  FlaskConical,
  FolderOpen,
  Lock,
  LockOpen,
  Plus,
  Send,
  Settings2,
  Sparkles,
  Square,
  Tag,
  Terminal,
  X,
} from "lucide-react";
import type { FuzzPayloadSpec, FuzzResultItem, WorkbenchTab } from "../types";
import {
  buildCurlCommand,
  countFuzzMarkers,
  extractTargetFromRawHttp,
  formatBytes,
  tryBeautifyHttp,
} from "../lib/httpFormat";
import { HttpEditor, type HttpEditorHandle } from "../components/HttpEditor";
import { HexViewer } from "../components/HexViewer";

interface WorkbenchViewProps {
  tabs: WorkbenchTab[];
  activeTabId: string;
  onSelectTab: (id: string) => void;
  onNewTab: (initial?: Partial<WorkbenchTab>) => void;
  onCloseTab: (id: string) => void;
  onUpdateTab: (id: string, updater: (t: WorkbenchTab) => WorkbenchTab) => void;
  onSendSingle: (tabId: string) => void;
  onStartFuzz: (tabId: string) => void;
  onCancelFuzz: (tabId: string) => void;
}

const DEFAULT_PAYLOAD_SPEC: FuzzPayloadSpec = {
  kind: "list",
  items: ["admin", "test", "guest", "root"],
  start: 1,
  end: 100,
  step: 1,
  padWidth: 0,
  filePath: null,
};

type SortField = "index" | "status" | "resSize" | "durationMs";

export const WorkbenchView: React.FC<WorkbenchViewProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onUpdateTab,
  onSendSingle,
  onStartFuzz,
  onCancelFuzz,
}) => {
  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) ?? tabs[0],
    [tabs, activeTabId]
  );

  const editorRef = useRef<HttpEditorHandle | null>(null);
  const [resViewMode, setResViewMode] = useState<"raw" | "pretty" | "hex" | "preview">("raw");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [sortField, setSortField] = useState<SortField>("index");
  const [sortAsc, setSortAsc] = useState(true);
  const [activeMarkerIdx, setActiveMarkerIdx] = useState(0);

  const markersList = useMemo(() => {
    if (!activeTab) return [] as { start: number; end: number; text: string }[];
    const list: { start: number; end: number; text: string }[] = [];
    const re = /§([^§]*)§/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(activeTab.rawHttp)) !== null) {
      list.push({ start: m.index, end: m.index + m[0].length, text: m[1] });
    }
    return list;
  }, [activeTab]);

  const markerCount = markersList.length;

  const handleClearAllMarkers = () => {
    if (!activeTab) return;
    onUpdateTab(activeTab.id, (t) => ({
      ...t,
      rawHttp: t.rawHttp.replace(/§/g, ""),
    }));
  };

  const handleRemoveSingleMarker = (idx: number) => {
    if (!activeTab) return;
    const target = markersList[idx];
    if (!target) return;
    onUpdateTab(activeTab.id, (t) => {
      const nextRaw =
        t.rawHttp.slice(0, target.start) + target.text + t.rawHttp.slice(target.end);
      const nextSpecs = t.payloadSpecs.filter((_, i) => i !== idx);
      return {
        ...t,
        rawHttp: nextRaw,
        payloadSpecs: nextSpecs.length > 0 ? nextSpecs : t.payloadSpecs,
      };
    });
  };

  // Keep payloadSpecs synced with marker count
  useEffect(() => {
    if (!activeTab || markerCount === 0) return;
    if (activeTab.payloadSpecs.length < markerCount) {
      onUpdateTab(activeTab.id, (t) => {
        const next = [...t.payloadSpecs];
        while (next.length < markerCount) {
          next.push({ ...DEFAULT_PAYLOAD_SPEC, items: [...DEFAULT_PAYLOAD_SPEC.items] });
        }
        return { ...t, payloadSpecs: next };
      });
    }
    if (activeMarkerIdx >= markerCount) {
      setActiveMarkerIdx(Math.max(0, markerCount - 1));
    }
  }, [activeTab, markerCount, activeMarkerIdx, onUpdateTab]);

  // Ctrl+Enter sends Repeater or starts Fuzz
  useEffect(() => {
    if (!activeTab) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        if (markerCount > 0) {
          if (!activeTab.fuzzRunning) onStartFuzz(activeTab.id);
        } else if (!activeTab.sending) {
          onSendSingle(activeTab.id);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeTab, markerCount, onSendSingle, onStartFuzz]);

  const sortedFuzzResults = useMemo(() => {
    if (!activeTab) return [];
    const copy = [...activeTab.fuzzResults];
    copy.sort((a, b) => {
      const diff = a[sortField] - b[sortField];
      return sortAsc ? diff : -diff;
    });
    return copy;
  }, [activeTab, sortField, sortAsc]);

  const selectedFuzzRow: FuzzResultItem | null = useMemo(() => {
    if (!activeTab || activeTab.selectedFuzzIndex === null) return null;
    return activeTab.fuzzResults.find((r) => r.index === activeTab.selectedFuzzIndex) ?? null;
  }, [activeTab]);

  if (!activeTab) return null;

  const isFuzzMode = markerCount > 0 || activeTab.fuzzResults.length > 0 || activeTab.fuzzRunning;
  const curSpec = activeTab.payloadSpecs[activeMarkerIdx] ?? DEFAULT_PAYLOAD_SPEC;

  const updateCurrentPayloadSpec = (patch: Partial<FuzzPayloadSpec>) => {
    onUpdateTab(activeTab.id, (t) => {
      const specs = [...t.payloadSpecs];
      while (specs.length <= activeMarkerIdx) {
        specs.push({ ...DEFAULT_PAYLOAD_SPEC, items: [...DEFAULT_PAYLOAD_SPEC.items] });
      }
      specs[activeMarkerIdx] = { ...specs[activeMarkerIdx], ...patch };
      return { ...t, payloadSpecs: specs };
    });
  };

  const pickDictFile = async () => {
    try {
      const selected = await openFileDialog({
        multiple: false,
        title: "选择 Fuzz 字典文件",
        filters: [{ name: "文本字典", extensions: ["txt", "dict", "lst", "csv", "*"] }],
      });
      if (typeof selected === "string") {
        updateCurrentPayloadSpec({ kind: "file", filePath: selected });
      }
    } catch {
      // cancelled
    }
  };

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc((a) => !a);
    } else {
      setSortField(field);
      setSortAsc(field === "index");
    }
  };

  const doCopy = (key: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1200);
  };

  const handleRawChange = (nextRaw: string) => {
    const prevInferred = extractTargetFromRawHttp(activeTab.rawHttp, activeTab.useHttps);
    const nextInferred = extractTargetFromRawHttp(nextRaw, activeTab.useHttps);
    onUpdateTab(activeTab.id, (t) => {
      const hostWasInSync = !t.host || t.host === prevInferred.host;
      return {
        ...t,
        rawHttp: nextRaw,
        host: hostWasInSync && nextInferred.host ? nextInferred.host : t.host,
        port: hostWasInSync && nextInferred.host ? nextInferred.port : t.port,
      };
    });
  };

  const handleSyncHostFromRaw = () => {
    const inferred = extractTargetFromRawHttp(activeTab.rawHttp, activeTab.useHttps);
    if (inferred.host) {
      onUpdateTab(activeTab.id, (t) => ({
        ...t,
        host: inferred.host,
        port: inferred.port,
      }));
    }
  };

  const statusColor = (code: number) => {
    if (code === 0) return "text-rose-500";
    if (code >= 200 && code < 300) return "text-emerald-600 dark:text-emerald-400";
    if (code >= 300 && code < 400) return "text-amber-600 dark:text-amber-400";
    return "text-rose-600 dark:text-rose-400";
  };

  const singleResText = useMemo(() => {
    if (!activeTab.lastResponse) return "";
    return resViewMode === "pretty"
      ? tryBeautifyHttp(activeTab.lastResponse.rawText)
      : activeTab.lastResponse.rawText;
  }, [activeTab.lastResponse, resViewMode]);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Minimalist Tab Bar */}
      <div
        className="h-10 px-2.5 border-b flex items-center gap-1 overflow-x-auto shrink-0 select-none"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-subtle)",
        }}
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTab.id;
          const markers = countFuzzMarkers(tab.rawHttp);
          return (
            <div
              key={tab.id}
              onClick={() => onSelectTab(tab.id)}
              className="group h-7 px-2.5 rounded-md flex items-center gap-1.5 text-xs cursor-pointer shrink-0 max-w-[200px] border transition-colors"
              style={{
                backgroundColor: active ? "var(--bg-surface)" : "transparent",
                borderColor: active ? "var(--border-subtle)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              {markers > 0 && (
                <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" title="Fuzz 模式" />
              )}
              <span className="truncate font-mono-code text-[11.5px]">{tab.title}</span>
              {tabs.length > 1 && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  className="opacity-0 group-hover:opacity-70 hover:!opacity-100 p-0.5 rounded cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          onClick={() => onNewTab()}
          className="h-7 w-7 rounded-md flex items-center justify-center cursor-pointer hover:opacity-80 shrink-0"
          style={{ color: "var(--text-secondary)" }}
          title="新建空白重放 / Fuzz 标签页"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Crisp Action & Target Bar (Zero Clutter) */}
      <div
        className="h-11 px-3.5 border-b flex items-center justify-between gap-2.5 shrink-0"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          {/* Primary Smart Send / Fuzz Button */}
          {activeTab.fuzzRunning ? (
            <button
              onClick={() => onCancelFuzz(activeTab.id)}
              className="h-8 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer bg-rose-500 text-white hover:bg-rose-600 shrink-0"
            >
              <Square className="w-3 h-3 fill-current" />
              停止 ({activeTab.fuzzCompleted}/{activeTab.fuzzTotal})
            </button>
          ) : markerCount > 0 ? (
            <button
              onClick={() => onStartFuzz(activeTab.id)}
              className="h-8 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer bg-amber-500 text-white hover:bg-amber-600 shrink-0"
              title="以设定并发数开始无限制 Fuzz (Ctrl+Enter)"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              开始 Fuzz ({markerCount} 处标记)
            </button>
          ) : (
            <button
              onClick={() => onSendSingle(activeTab.id)}
              disabled={activeTab.sending}
              className="h-8 px-3.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 disabled:opacity-50 shrink-0"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
              title="发送单次重放请求 (Ctrl+Enter)"
            >
              <Send className="w-3.5 h-3.5" />
              {activeTab.sending ? "发送中..." : "发送重放"}
            </button>
          )}

          {/* Insert & Clear §payload§ marker buttons */}
          <button
            onClick={() => editorRef.current?.wrapSelectionWithFuzzMarker()}
            className="h-8 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 border cursor-pointer hover:opacity-90 shrink-0"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-strong)",
              color: "var(--text-primary)",
            }}
            title="选中请求中任意参数点此插入 §标记§（再次选中已标记项点击可取消）"
          >
            <Tag className="w-3.5 h-3.5 text-amber-500" />
            插入标记
          </button>

          {markerCount > 0 && (
            <button
              onClick={handleClearAllMarkers}
              className="h-8 px-2.5 rounded-lg text-xs inline-flex items-center gap-1 border cursor-pointer hover:opacity-90 shrink-0"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-strong)",
                color: "var(--text-secondary)",
              }}
              title="一键清除所有 § 标记（保留原参数内容），切回普通单次重放"
            >
              <Eraser className="w-3.5 h-3.5" />
              清除标记
            </button>
          )}

          {/* Target Host / Port / HTTPS */}
          <div
            className="h-8 flex items-center rounded-lg border overflow-hidden min-w-0"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-strong)",
            }}
          >
            <button
              onClick={() =>
                onUpdateTab(activeTab.id, (t) => ({
                  ...t,
                  useHttps: !t.useHttps,
                  port: !t.useHttps ? (t.port === 80 ? 443 : t.port) : t.port === 443 ? 80 : t.port,
                }))
              }
              className="h-full px-2 text-[11px] font-mono-code font-semibold inline-flex items-center gap-1 border-r cursor-pointer shrink-0"
              style={{
                borderColor: "var(--border-subtle)",
                color: activeTab.useHttps ? "#10b981" : "var(--text-secondary)",
                backgroundColor: "var(--bg-subtle)",
              }}
              title="点击切换 HTTPS / HTTP"
            >
              {activeTab.useHttps ? (
                <Lock className="w-3 h-3" />
              ) : (
                <LockOpen className="w-3 h-3" />
              )}
              {activeTab.useHttps ? "HTTPS" : "HTTP"}
            </button>
            <input
              value={activeTab.host}
              onChange={(e) =>
                onUpdateTab(activeTab.id, (t) => ({ ...t, host: e.target.value }))
              }
              onDoubleClick={handleSyncHostFromRaw}
              placeholder="目标主机 (自动识别 Host 头)"
              className="h-full w-36 px-2 bg-transparent outline-none text-xs font-mono-code"
              style={{ color: "var(--text-primary)" }}
            />
            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
              :
            </span>
            <input
              type="number"
              value={activeTab.port}
              onChange={(e) =>
                onUpdateTab(activeTab.id, (t) => ({
                  ...t,
                  port: parseInt(e.target.value, 10) || (t.useHttps ? 443 : 80),
                }))
              }
              className="h-full w-16 px-1.5 bg-transparent outline-none text-xs font-mono-code"
              style={{ color: "var(--text-primary)" }}
            />
          </div>
        </div>

        {/* Right: Beautify / Copy cURL / Collapsible Advanced Popover */}
        <div className="flex items-center gap-1 relative">
          <button
            onClick={() =>
              onUpdateTab(activeTab.id, (t) => ({
                ...t,
                rawHttp: tryBeautifyHttp(t.rawHttp),
              }))
            }
            className="h-7 px-2 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
            title="美化 JSON 请求体"
          >
            <Sparkles className="w-3.5 h-3.5" />
            美化
          </button>

          <button
            onClick={() =>
              doCopy(
                "wb-curl",
                buildCurlCommand(
                  activeTab.rawHttp,
                  activeTab.useHttps ? "https" : "http",
                  activeTab.host,
                  activeTab.port
                )
              )
            }
            className="h-7 px-2 rounded-md text-xs inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
            style={{ color: "var(--text-secondary)" }}
          >
            {copiedKey === "wb-curl" ? (
              <Check className="w-3.5 h-3.5 text-emerald-500" />
            ) : (
              <Terminal className="w-3.5 h-3.5" />
            )}
            cURL
          </button>

          <button
            onClick={() => setAdvancedOpen((o) => !o)}
            className="h-7 px-2 rounded-md text-xs inline-flex items-center gap-1 border cursor-pointer"
            style={{
              backgroundColor: advancedOpen ? "var(--accent-soft)" : "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: advancedOpen ? "var(--accent)" : "var(--text-secondary)",
            }}
            title="低频高级发包参数（默认折叠）"
          >
            <Settings2 className="w-3.5 h-3.5" />
            高级
          </button>

          {advancedOpen && (
            <div
              className="absolute right-0 top-9 z-40 w-72 rounded-xl border shadow-xl p-3.5 space-y-3"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">高级发包选项</span>
                <button
                  onClick={() => setAdvancedOpen(false)}
                  className="p-0.5 cursor-pointer"
                  style={{ color: "var(--text-muted)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span>自动修复 Content-Length</span>
                <input
                  type="checkbox"
                  checked={activeTab.autoFixContentLength}
                  onChange={(e) =>
                    onUpdateTab(activeTab.id, (t) => ({
                      ...t,
                      autoFixContentLength: e.target.checked,
                    }))
                  }
                  className="accent-blue-600"
                />
              </label>

              <label className="flex items-center justify-between text-xs cursor-pointer">
                <span>自动跟随重定向 (301/302)</span>
                <input
                  type="checkbox"
                  checked={activeTab.followRedirects}
                  onChange={(e) =>
                    onUpdateTab(activeTab.id, (t) => ({
                      ...t,
                      followRedirects: e.target.checked,
                    }))
                  }
                  className="accent-blue-600"
                />
              </label>

              <div className="space-y-1">
                <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  单次超时 (ms)
                </label>
                <input
                  type="number"
                  value={activeTab.timeoutMs}
                  onChange={(e) =>
                    onUpdateTab(activeTab.id, (t) => ({
                      ...t,
                      timeoutMs: Math.max(500, parseInt(e.target.value, 10) || 15000),
                    }))
                  }
                  className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                  独立转发代理（留空跟随全局设置）
                </label>
                <input
                  value={activeTab.proxyOverride ?? ""}
                  onChange={(e) =>
                    onUpdateTab(activeTab.id, (t) => ({
                      ...t,
                      proxyOverride: e.target.value.trim() ? e.target.value : null,
                    }))
                  }
                  placeholder="http://127.0.0.1:7890"
                  className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Optional AI Purpose / Note Strip */}
      {activeTab.note && (
        <div
          className="px-3 py-1.5 border-b flex items-center justify-between gap-2 shrink-0 text-xs"
          style={{
            backgroundColor: "rgba(139, 92, 246, 0.08)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="shrink-0 px-1.5 py-0.5 rounded text-[10.5px] leading-none font-semibold bg-violet-500/15 text-violet-600 dark:text-violet-400">
              AI 说明
            </span>
            <span
              className="select-text break-all"
              style={{ color: "var(--text-primary)" }}
            >
              {activeTab.note}
            </span>
          </div>
          <button
            onClick={() => onUpdateTab(activeTab.id, (t) => ({ ...t, note: null }))}
            className="p-0.5 rounded cursor-pointer hover:opacity-80 shrink-0"
            style={{ color: "var(--text-muted)" }}
            title="隐藏此条说明"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main Two-Column Workbench */}
      <div
        className="flex-1 grid grid-cols-2 divide-x min-h-0 overflow-hidden"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        {/* LEFT COLUMN: Request Editor + Adaptive Fuzz Payload Drawer */}
        <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
          <div className="flex-1 min-h-0 overflow-hidden">
            <HttpEditor
              ref={editorRef}
              value={activeTab.rawHttp}
              onChange={handleRawChange}
              placeholder="在此粘贴或编辑原始 HTTP 报文；选中参数点击顶部「插入 Fuzz 标记」即可并发爆破"
            />
          </div>

          {/* Adaptive Fuzz Panel: ONLY visible when §marker§ is inserted! */}
          {markerCount > 0 && (
            <div
              className="border-t p-3 space-y-2.5 shrink-0 max-h-[250px] overflow-y-auto"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
              }}
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                    Fuzz Payload 配置
                  </span>
                  <div className="flex items-center gap-1 ml-1 flex-wrap">
                    {markersList.map((m, idx) => (
                      <span
                        key={idx}
                        onClick={() => setActiveMarkerIdx(idx)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-mono-code cursor-pointer border max-w-[140px]"
                        style={{
                          backgroundColor:
                            activeMarkerIdx === idx ? "var(--accent-soft)" : "var(--bg-subtle)",
                          borderColor:
                            activeMarkerIdx === idx
                              ? "rgba(59,130,246,0.4)"
                              : "var(--border-subtle)",
                          color:
                            activeMarkerIdx === idx
                              ? "var(--accent)"
                              : "var(--text-secondary)",
                        }}
                        title={`标记 #${idx + 1}: ${m.text}`}
                      >
                        <span className="truncate">
                          #{idx + 1} {m.text.slice(0, 10)}
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveSingleMarker(idx);
                          }}
                          className="opacity-60 hover:opacity-100 cursor-pointer shrink-0"
                          title="移除此标记（保留原内容）"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs">
                  {markerCount > 1 && (
                    <select
                      value={activeTab.fuzzMode}
                      onChange={(e) =>
                        onUpdateTab(activeTab.id, (t) => ({
                          ...t,
                          fuzzMode: e.target.value as "clusterBomb" | "pitchfork",
                        }))
                      }
                      className="h-7 px-2 rounded-md border text-xs outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    >
                      <option value="clusterBomb">交叉乘积 (Cluster Bomb)</option>
                      <option value="pitchfork">同步配对 (Pitchfork)</option>
                    </select>
                  )}

                  <label className="inline-flex items-center gap-1.5 text-xs">
                    <span style={{ color: "var(--text-secondary)" }}>并发</span>
                    <input
                      type="number"
                      min={1}
                      max={512}
                      value={activeTab.concurrency}
                      onChange={(e) =>
                        onUpdateTab(activeTab.id, (t) => ({
                          ...t,
                          concurrency: Math.max(1, Math.min(512, parseInt(e.target.value, 10) || 20)),
                        }))
                      }
                      className="w-14 h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    />
                  </label>
                </div>
              </div>

              {/* Payload Type Segmented Tabs */}
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: "list", label: "手动列表" },
                    { id: "numbers", label: "数字序列" },
                    { id: "file", label: "字典文件" },
                  ] as const
                ).map((k) => (
                  <button
                    key={k.id}
                    onClick={() => updateCurrentPayloadSpec({ kind: k.id })}
                    className="px-2.5 py-1 rounded-md text-[11.5px] font-medium cursor-pointer border"
                    style={{
                      backgroundColor:
                        curSpec.kind === k.id ? "var(--bg-subtle)" : "transparent",
                      borderColor:
                        curSpec.kind === k.id ? "var(--border-strong)" : "transparent",
                      color:
                        curSpec.kind === k.id ? "var(--text-primary)" : "var(--text-secondary)",
                    }}
                  >
                    {k.label}
                  </button>
                ))}
              </div>

              {curSpec.kind === "list" && (
                <textarea
                  value={curSpec.items.join("\n")}
                  onChange={(e) =>
                    updateCurrentPayloadSpec({
                      items: e.target.value.split("\n"),
                    })
                  }
                  rows={4}
                  placeholder="每行一个 Payload..."
                  className="w-full p-2 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500 resize-none"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
              )}

              {curSpec.kind === "numbers" && (
                <div className="grid grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      起始
                    </label>
                    <input
                      type="number"
                      value={curSpec.start}
                      onChange={(e) =>
                        updateCurrentPayloadSpec({ start: parseInt(e.target.value, 10) || 0 })
                      }
                      className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      结束
                    </label>
                    <input
                      type="number"
                      value={curSpec.end}
                      onChange={(e) =>
                        updateCurrentPayloadSpec({ end: parseInt(e.target.value, 10) || 100 })
                      }
                      className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      步长
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={curSpec.step}
                      onChange={(e) =>
                        updateCurrentPayloadSpec({
                          step: Math.max(1, parseInt(e.target.value, 10) || 1),
                        })
                      }
                      className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      补零位数
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={12}
                      value={curSpec.padWidth}
                      onChange={(e) =>
                        updateCurrentPayloadSpec({
                          padWidth: Math.max(0, parseInt(e.target.value, 10) || 0),
                        })
                      }
                      className="w-full h-7 px-2 rounded-md border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: "var(--bg-canvas)",
                        borderColor: "var(--border-strong)",
                      }}
                    />
                  </div>
                </div>
              )}

              {curSpec.kind === "file" && (
                <div className="flex items-center gap-2">
                  <div
                    className="flex-1 h-8 px-2.5 rounded-lg border flex items-center text-xs font-mono-code truncate"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-strong)",
                      color: curSpec.filePath ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {curSpec.filePath || "未选择字典文件..."}
                  </div>
                  <button
                    onClick={pickDictFile}
                    className="h-8 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-strong)",
                    }}
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    选择字典
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* RIGHT COLUMN: Single Response Viewer OR High-Speed Fuzz Results Table */}
        <div
          className="flex flex-col min-w-0 min-h-0 overflow-hidden"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          {isFuzzMode && (activeTab.fuzzResults.length > 0 || activeTab.fuzzRunning) ? (
            <div className="h-full flex flex-col overflow-hidden">
              <div
                className="h-9 px-3 border-b flex items-center justify-between shrink-0"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold">Fuzz 结果</span>
                  <span className="font-mono-code text-[11px]" style={{ color: "var(--text-muted)" }}>
                    {activeTab.fuzzCompleted} / {activeTab.fuzzTotal}
                  </span>
                  {activeTab.fuzzRunning && (
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                  )}
                </div>

                {activeTab.fuzzResults.length > 0 && !activeTab.fuzzRunning && (
                  <button
                    onClick={() =>
                      onUpdateTab(activeTab.id, (t) => ({
                        ...t,
                        fuzzResults: [],
                        selectedFuzzIndex: null,
                        fuzzCompleted: 0,
                        fuzzTotal: 0,
                      }))
                    }
                    className="text-[11px] cursor-pointer hover:opacity-80"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    清空结果
                  </button>
                )}
              </div>

              {/* Sortable Fuzz Table */}
              <div
                className="overflow-auto shrink-0 border-b"
                style={{
                  height: selectedFuzzRow ? "46%" : "100%",
                  borderColor: "var(--border-subtle)",
                  backgroundColor: "var(--bg-surface)",
                }}
              >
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
                        onClick={() => toggleSort("index")}
                        className="w-14 py-1.5 px-2.5 text-left font-medium cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-0.5">
                          # <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </span>
                      </th>
                      <th className="py-1.5 px-2 text-left font-medium">Payload</th>
                      <th
                        onClick={() => toggleSort("status")}
                        className="w-20 py-1.5 px-2 text-left font-medium cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-0.5">
                          状态 <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </span>
                      </th>
                      <th
                        onClick={() => toggleSort("resSize")}
                        className="w-24 py-1.5 px-2 text-right font-medium cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-0.5 justify-end">
                          长度 <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </span>
                      </th>
                      <th
                        onClick={() => toggleSort("durationMs")}
                        className="w-20 py-1.5 px-2.5 text-right font-medium cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-0.5 justify-end">
                          耗时 <ArrowUpDown className="w-3 h-3 opacity-60" />
                        </span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedFuzzResults.map((row) => {
                      const active = row.index === activeTab.selectedFuzzIndex;
                      return (
                        <tr
                          key={row.index}
                          onClick={() =>
                            onUpdateTab(activeTab.id, (t) => ({
                              ...t,
                              selectedFuzzIndex: row.index,
                            }))
                          }
                          className="border-b cursor-pointer"
                          style={{
                            borderColor: "var(--border-subtle)",
                            backgroundColor: active ? "var(--accent-soft)" : "transparent",
                          }}
                        >
                          <td
                            className="py-1.5 px-2.5 font-mono-code text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {row.index}
                          </td>
                          <td className="py-1.5 px-2 truncate font-mono-code">
                            {row.payloads.join(" | ")}
                          </td>
                          <td
                            className={`py-1.5 px-2 font-mono-code font-semibold ${statusColor(
                              row.status
                            )}`}
                          >
                            {row.error ? "ERR" : row.status}
                          </td>
                          <td
                            className="py-1.5 px-2 text-right font-mono-code text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {row.resSize} B
                          </td>
                          <td
                            className="py-1.5 px-2.5 text-right font-mono-code text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {row.durationMs}ms
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Selected Fuzz Row Detail */}
              {selectedFuzzRow && (
                <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                  <div
                    className="h-8 px-3 border-b flex items-center justify-between shrink-0"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <span className="text-[11.5px] font-mono-code truncate">
                      #{selectedFuzzRow.index} · Payload: {selectedFuzzRow.payloads.join(" | ")}
                    </span>
                    <button
                      onClick={() =>
                        onNewTab({
                          title: `Replay #${selectedFuzzRow.index}`,
                          rawHttp: selectedFuzzRow.requestRaw,
                          host: activeTab.host,
                          port: activeTab.port,
                          useHttps: activeTab.useHttps,
                        })
                      }
                      className="px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer"
                      style={{
                        backgroundColor: "var(--accent)",
                        color: "var(--accent-fg)",
                      }}
                    >
                      打开到新标签重放
                    </button>
                  </div>
                  <div className="flex-1 min-h-0 overflow-hidden">
                    {selectedFuzzRow.error ? (
                      <div className="p-3 text-xs text-rose-500 font-mono-code">
                        {selectedFuzzRow.error}
                      </div>
                    ) : (
                      <HttpEditor value={selectedFuzzRow.responseRaw} readOnly />
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Single Repeater Response Viewer */
            <div className="h-full flex flex-col overflow-hidden">
              <div
                className="h-9 px-3 border-b flex items-center justify-between shrink-0"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold">响应</span>
                  {activeTab.lastResponse && !activeTab.lastResponse.error && (
                    <>
                      <span
                        className={`text-xs font-mono-code font-semibold ${statusColor(
                          activeTab.lastResponse.status
                        )}`}
                      >
                        {activeTab.lastResponse.status} {activeTab.lastResponse.statusText}
                      </span>
                      <span
                        className="text-[11px] font-mono-code"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {formatBytes(activeTab.lastResponse.resSize)} ·{" "}
                        {activeTab.lastResponse.durationMs}ms
                      </span>
                    </>
                  )}
                </div>

                {activeTab.lastResponse && !activeTab.lastResponse.error && (
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: "raw", label: "原文", icon: <FileText className="w-3 h-3" /> },
                        { id: "pretty", label: "美化", icon: <Sparkles className="w-3 h-3" /> },
                        { id: "hex", label: "HEX", icon: <Code2 className="w-3 h-3" /> },
                        { id: "preview", label: "预览", icon: <Eye className="w-3 h-3" /> },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        onClick={() => setResViewMode(m.id)}
                        className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          backgroundColor:
                            resViewMode === m.id ? "var(--accent-soft)" : "transparent",
                          color:
                            resViewMode === m.id ? "var(--accent)" : "var(--text-secondary)",
                        }}
                      >
                        {m.icon}
                        {m.label}
                      </button>
                    ))}
                    <button
                      onClick={() => doCopy("wb-res", activeTab.lastResponse?.rawText ?? "")}
                      className="p-1 rounded cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                      title="复制响应报文"
                    >
                      {copiedKey === "wb-res" ? (
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                )}
              </div>

              <div className="flex-1 min-h-0 overflow-hidden">
                {!activeTab.lastResponse ? (
                  <div
                    className="h-full flex flex-col items-center justify-center gap-2 text-xs select-none px-6 text-center"
                    style={{ color: "var(--text-muted)", backgroundColor: "var(--code-bg)" }}
                  >
                    <div>左侧编辑请求后按 Ctrl+Enter 发送单次重放</div>
                    <div className="text-[11px]">
                      如需并发 Fuzz，选中请求中的任意参数点「插入 Fuzz 标记」即可自动切换
                    </div>
                  </div>
                ) : activeTab.lastResponse.error ? (
                  <div
                    className="p-4 text-xs text-rose-500 font-mono-code whitespace-pre-wrap h-full"
                    style={{ backgroundColor: "var(--code-bg)" }}
                  >
                    发送失败：{activeTab.lastResponse.error}
                  </div>
                ) : resViewMode === "hex" ? (
                  <HexViewer
                    base64={activeTab.lastResponse.rawB64}
                    fallbackText={activeTab.lastResponse.rawText}
                  />
                ) : resViewMode === "preview" ? (
                  <iframe
                    sandbox=""
                    srcDoc={activeTab.lastResponse.bodyText}
                    title="HTML Preview"
                    className="w-full h-full border-0 bg-white"
                  />
                ) : (
                  <HttpEditor value={singleResText} readOnly />
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
