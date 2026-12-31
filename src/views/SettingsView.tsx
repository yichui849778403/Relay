import React, { useEffect, useState } from "react";
import { save as saveFileDialog } from "@tauri-apps/plugin-dialog";
import {
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Download,
  Globe,
  Palette,
  RefreshCw,
  Shield,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react";
import type { AppConfig, ProxyStatus, ProxyTestResult, ThemeMode } from "../types";
import { api } from "../lib/tauri";

interface SettingsViewProps {
  config: AppConfig;
  status: ProxyStatus;
  lanIps: string[];
  onRefreshLanIps: () => Promise<void>;
  onOpenMcpConfig: (pendingApply?: boolean) => void;
  onSaveConfig: (next: AppConfig, restartIfRunning?: boolean) => Promise<AppConfig>;
  onUpdateMcp: (
    enabled: boolean,
    bindHost: string,
    port: number,
    authToken: string,
    allowSend: boolean
  ) => Promise<AppConfig>;
  onToast: (msg: string, tone?: "info" | "error") => void;
}

type McpBindMode = "local" | "lan" | "custom";

function detectBindMode(host: string): McpBindMode {
  const h = host.trim();
  if (h === "" || h === "127.0.0.1" || h === "::1") return "local";
  if (h === "0.0.0.0" || h === "::") return "lan";
  return "custom";
}

function isLoopbackHostStr(host: string): boolean {
  const h = host.trim();
  return h === "127.0.0.1" || h === "::1" || h.startsWith("127.");
}

function formatUrlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

const ToggleSwitch: React.FC<{
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}> = ({ checked, disabled, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    disabled={disabled}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-[20px] w-[36px] shrink-0 items-center rounded-full p-[3px] transition-colors cursor-pointer disabled:opacity-50 ${
      checked ? "bg-blue-600" : "bg-slate-300 dark:bg-slate-700"
    }`}
  >
    <span
      className={`block h-[14px] w-[14px] rounded-full bg-white shadow-xs transition-transform duration-150 ${
        checked ? "translate-x-[16px]" : "translate-x-0"
      }`}
    />
  </button>
);

const MCP_TOOLS = [
  "relay_status",
  "relay_list_traffic",
  "relay_search_traffic",
  "relay_get_packet",
  "relay_push_to_workbench",
  "relay_send_request",
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  config,
  status,
  lanIps,
  onRefreshLanIps,
  onOpenMcpConfig,
  onSaveConfig,
  onUpdateMcp,
  onToast,
}) => {
  const [draft, setDraft] = useState<AppConfig>(config);
  const [bindMode, setBindMode] = useState<McpBindMode>(() =>
    detectBindMode(config.mcpBindHost)
  );
  const [customBindHost, setCustomBindHost] = useState<string>(() =>
    detectBindMode(config.mcpBindHost) === "custom" ? config.mcpBindHost : lanIps[0] ?? ""
  );
  const [testingProxy, setTestingProxy] = useState(false);
  const [testResult, setTestResult] = useState<ProxyTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [mcpBusy, setMcpBusy] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [copiedMcp, setCopiedMcp] = useState(false);

  useEffect(() => {
    void onRefreshLanIps();
  }, [onRefreshLanIps]);

  // Keep quick-toggled settings (theme / MCP running / AI send gate) in sync with TopBar
  useEffect(() => {
    setDraft((d) => {
      if (
        d.theme === config.theme &&
        d.mcpEnabled === config.mcpEnabled &&
        d.mcpAllowSend === config.mcpAllowSend
      ) {
        return d;
      }
      return {
        ...d,
        theme: config.theme,
        mcpEnabled: config.mcpEnabled,
        mcpAllowSend: config.mcpAllowSend,
      };
    });
  }, [config.theme, config.mcpEnabled, config.mcpAllowSend]);

  const effectiveBindHost =
    bindMode === "local"
      ? "127.0.0.1"
      : bindMode === "lan"
        ? "0.0.0.0"
        : customBindHost.trim();

  const needsToken = effectiveBindHost !== "" && !isLoopbackHostStr(effectiveBindHost);

  const syncFromSavedMcp = (saved: AppConfig) => {
    const mode = detectBindMode(saved.mcpBindHost);
    setDraft(saved);
    setBindMode(mode);
    if (mode === "custom") {
      setCustomBindHost(saved.mcpBindHost);
    }
  };

  const handleSelectBindMode = async (nextMode: McpBindMode) => {
    setBindMode(nextMode);
    let nextHost =
      nextMode === "local"
        ? "127.0.0.1"
        : nextMode === "lan"
          ? "0.0.0.0"
          : customBindHost.trim();
    if (nextMode === "custom" && !nextHost && lanIps.length > 0) {
      nextHost = lanIps[0];
      setCustomBindHost(nextHost);
    }
    setDraft((d) => ({ ...d, mcpBindHost: nextHost }));

    if (nextMode !== "local" && !draft.mcpAuthToken.trim()) {
      try {
        const tok = await api.generateMcpToken();
        setDraft((d) => (d.mcpAuthToken.trim() ? d : { ...d, mcpAuthToken: tok }));
      } catch {
        // Backend will auto-generate when applied
      }
    }
  };

  const handleRegenerateToken = async () => {
    try {
      const tok = await api.generateMcpToken();
      setDraft((d) => ({ ...d, mcpAuthToken: tok }));
      setCopiedToken(false);
    } catch (e) {
      onToast(`生成 Token 失败: ${String(e)}`, "error");
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
  };

  const handleCopyToken = async () => {
    const tok = draft.mcpAuthToken.trim();
    if (!tok) return;
    await copyText(tok);
    setCopiedToken(true);
    onToast("已复制局域网访问 Token");
    setTimeout(() => setCopiedToken(false), 1500);
  };

  const handleSave = async (restart = false) => {
    if (!effectiveBindHost) {
      onToast("请输入有效的 MCP 监听网卡 IP", "error");
      return;
    }
    setSaving(true);
    try {
      const nextCfg: AppConfig = {
        ...draft,
        mcpBindHost: effectiveBindHost,
        mcpAuthToken: draft.mcpAuthToken.trim(),
      };
      const saved = await onSaveConfig(nextCfg, restart);
      syncFromSavedMcp(saved);
      onToast(restart && status.running ? "配置已保存并重启代理监听" : "配置已保存");
    } catch (e) {
      onToast(`保存失败: ${String(e)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    setTestResult(null);
    try {
      const res = await api.testProxyConnectivity(draft.upstreamProxy);
      setTestResult(res);
    } finally {
      setTestingProxy(false);
    }
  };

  const handleExportCa = async () => {
    try {
      const path = await saveFileDialog({
        defaultPath: "relay-ca.crt",
        filters: [{ name: "X.509 根证书", extensions: ["crt", "pem"] }],
      });
      if (path) {
        await api.exportCaCert(path);
        onToast(`CA 根证书已导出至 ${path}`);
      }
    } catch (e) {
      onToast(`导出失败: ${String(e)}`, "error");
    }
  };

  const handleClearChromeSession = async () => {
    await api.clearChromeSession();
    onToast("已清理隔离 Chrome 的临时登录态目录");
  };

  const applyMcpInstant = async (
    enabled: boolean,
    bindHost: string,
    port: number,
    authToken: string,
    allowSend: boolean
  ) => {
    if (!bindHost.trim()) {
      onToast("请输入有效的 MCP 监听网卡 IP", "error");
      return;
    }
    setMcpBusy(true);
    try {
      const saved = await onUpdateMcp(
        enabled,
        bindHost.trim(),
        port,
        authToken.trim(),
        allowSend
      );
      syncFromSavedMcp(saved);
    } catch (e) {
      onToast(`MCP 设置失败: ${String(e)}`, "error");
    } finally {
      setMcpBusy(false);
    }
  };

  const mcpConfigDirty =
    effectiveBindHost !== config.mcpBindHost ||
    draft.mcpPort !== config.mcpPort ||
    draft.mcpAuthToken.trim() !== config.mcpAuthToken.trim() ||
    (status.mcpRunning &&
      (effectiveBindHost !== status.mcpBindHost || draft.mcpPort !== status.mcpPort));

  const previewBindHost = status.mcpRunning ? status.mcpBindHost : effectiveBindHost || "127.0.0.1";
  const previewPort = status.mcpRunning ? status.mcpPort : draft.mcpPort;
  const previewAuthRequired = status.mcpRunning ? status.mcpAuthRequired : needsToken;
  const previewToken = (status.mcpRunning ? config.mcpAuthToken : draft.mcpAuthToken).trim();
  const previewIsWildcard = previewBindHost === "0.0.0.0" || previewBindHost === "::";
  const previewAccessHost = previewAuthRequired
    ? previewIsWildcard
      ? lanIps[0] || "<本机局域网IP>"
      : previewBindHost
    : previewBindHost;
  const previewTokenQuery = previewAuthRequired
    ? `?token=${previewToken || "<开启后自动生成>"}`
    : "";
  const previewHttpUrl = `http://${formatUrlHost(previewAccessHost)}:${previewPort}/mcp${previewTokenQuery}`;

  const copyQuickHttpSnippet = async () => {
    const snippet = JSON.stringify(
      {
        mcpServers: {
          relay: {
            url: previewHttpUrl,
          },
        },
      },
      null,
      2
    );
    await copyText(snippet);
    setCopiedMcp(true);
    onToast("已复制 Streamable HTTP MCP 配置");
    setTimeout(() => setCopiedMcp(false), 1500);
  };

  return (
    <div
      className="h-full overflow-y-auto px-8 py-6"
      style={{ backgroundColor: "var(--bg-canvas)" }}
    >
      <div className="max-w-2xl mx-auto space-y-5 pb-10">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-base font-semibold tracking-tight">设置</h1>
            <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
              仅持久化轻量配置；所有抓包流量纯内存存储，退出即自动清空，不留磁盘垃圾。
            </p>
          </div>

          <button
            onClick={() => handleSave(true)}
            disabled={saving}
            className="h-8 px-4 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 disabled:opacity-50"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${saving ? "animate-spin" : ""}`} />
            保存配置
          </button>
        </div>

        {/* Card 1: Proxy & Upstream */}
        <section
          className="rounded-xl border p-5 space-y-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2 text-xs font-semibold">
            <Globe className="w-4 h-4" style={{ color: "var(--accent)" }} />
            监听与转发代理
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                监听主机
              </label>
              <input
                value={draft.listenHost}
                onChange={(e) => setDraft({ ...draft, listenHost: e.target.value })}
                placeholder="127.0.0.1 或 0.0.0.0"
                className="w-full h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                本机抓包用 127.0.0.1，手机/局域网抓包改 0.0.0.0
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                监听端口
              </label>
              <input
                type="number"
                value={draft.listenPort}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    listenPort: parseInt(e.target.value, 10) || 8083,
                  })
                }
                className="w-full h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
          </div>

          <div
            className="pt-3.5 border-t space-y-2.5"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-medium">上下游转发代理</div>
                <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                  将 MITM 抓包流量继续转发给 Clash / 内网隧道 / 被动扫描器（支持账号密码认证）
                </div>
              </div>
              <ToggleSwitch
                checked={draft.upstreamEnabled}
                onChange={(v) => setDraft({ ...draft, upstreamEnabled: v })}
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                value={draft.upstreamProxy}
                onChange={(e) => setDraft({ ...draft, upstreamProxy: e.target.value })}
                placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7890"
                className="flex-1 h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
              <button
                type="button"
                onClick={handleTestProxy}
                disabled={testingProxy}
                className="h-8 px-3 rounded-lg border text-xs cursor-pointer hover:opacity-90 shrink-0"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  borderColor: "var(--border-strong)",
                }}
              >
                {testingProxy ? "检测中..." : "连通性测试"}
              </button>
            </div>

            {testResult && (
              <div
                className={`text-xs flex items-center gap-1.5 ${
                  testResult.ok ? "text-emerald-600 dark:text-emerald-400" : "text-rose-500"
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                ) : (
                  <XCircle className="w-3.5 h-3.5" />
                )}
                <span>
                  {testResult.message}
                  {testResult.ok ? ` (${testResult.latencyMs}ms)` : ""}
                </span>
              </div>
            )}
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">HTTP/2 接入支持</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                关闭时强制与浏览器协商 HTTP/1.1（默认关闭，改包最稳）
              </div>
            </div>
            <ToggleSwitch
              checked={draft.http2Enabled}
              onChange={(v) => setDraft({ ...draft, http2Enabled: v })}
            />
          </div>
        </section>

        {/* Card 2: Built-in MCP Server (Local + LAN + Token Auth) */}
        <section
          className="rounded-xl border p-5 space-y-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center flex-wrap gap-2">
              <Cpu className="w-4 h-4" style={{ color: "var(--accent)" }} />
              <span className="text-xs font-semibold">内置 MCP 服务（AI 联动）</span>
              <span
                className={`inline-flex items-center gap-1 text-[10.5px] px-2 py-0.5 rounded-full font-medium ${
                  status.mcpRunning
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                    : "bg-slate-500/10 text-slate-500"
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    status.mcpRunning ? "bg-emerald-500" : "bg-slate-400"
                  }`}
                />
                {status.mcpRunning
                  ? `运行中 ${status.mcpBindHost}:${status.mcpPort}`
                  : "未启动"}
              </span>
              {status.mcpRunning && status.mcpAuthRequired && (
                <span className="text-[10.5px] px-2 py-0.5 rounded-full font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                  LAN · Token 鉴权
                </span>
              )}
            </div>
            <ToggleSwitch
              checked={draft.mcpEnabled}
              disabled={mcpBusy}
              onChange={(v) =>
                applyMcpInstant(
                  v,
                  effectiveBindHost,
                  draft.mcpPort,
                  draft.mcpAuthToken,
                  draft.mcpAllowSend
                )
              }
            />
          </div>

          {/* MCP Bind Scope (Local / LAN / Specific NIC) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                MCP 监听范围
              </span>
              {mcpConfigDirty && (
                <button
                  type="button"
                  disabled={mcpBusy}
                  onClick={() =>
                    applyMcpInstant(
                      draft.mcpEnabled,
                      effectiveBindHost,
                      draft.mcpPort,
                      draft.mcpAuthToken,
                      draft.mcpAllowSend
                    )
                  }
                  className="h-6 px-2.5 rounded-md text-[11px] font-medium cursor-pointer hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  {status.mcpRunning ? "应用并生效" : "保存 MCP 设置"}
                </button>
              )}
            </div>

            <div
              className="grid grid-cols-3 gap-1 rounded-lg p-1 border"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {(
                [
                  ["local", "仅本机 (127.0.0.1)"],
                  ["lan", "局域网 (0.0.0.0)"],
                  ["custom", "指定网卡 IP"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => void handleSelectBindMode(key)}
                  className="whitespace-nowrap rounded-md px-2 py-1.5 text-[11px] font-medium transition cursor-pointer"
                  style={{
                    backgroundColor: bindMode === key ? "var(--bg-surface)" : "transparent",
                    color:
                      bindMode === key ? "var(--text-primary)" : "var(--text-secondary)",
                    boxShadow: bindMode === key ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            {bindMode === "custom" && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={customBindHost}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCustomBindHost(val);
                    setDraft((d) => ({ ...d, mcpBindHost: val.trim() }));
                  }}
                  placeholder="例如 192.168.1.25 或 Tailscale IP"
                  className="h-8 min-w-0 flex-1 rounded-lg border px-2.5 font-mono-code text-xs outline-none focus:border-blue-500"
                  style={{
                    backgroundColor: "var(--bg-canvas)",
                    borderColor: "var(--border-strong)",
                  }}
                />
                {lanIps.length > 0 && (
                  <select
                    value={lanIps.includes(customBindHost.trim()) ? customBindHost.trim() : ""}
                    onChange={(e) => {
                      if (e.target.value) {
                        setCustomBindHost(e.target.value);
                        setDraft((d) => ({ ...d, mcpBindHost: e.target.value }));
                      }
                    }}
                    title="从本机网卡快速选择"
                    className="h-8 shrink-0 rounded-lg border px-2 font-mono-code text-[11px] outline-none focus:border-blue-500"
                    style={{
                      backgroundColor: "var(--bg-canvas)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <option value="">选择网卡 IP…</option>
                    {lanIps.map((ip, idx) => (
                      <option key={ip} value={ip}>
                        {ip}
                        {idx === 0 ? "（推荐）" : ""}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {needsToken && (
              <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/5 p-3">
                <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                  <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                  <span>局域网访问 Token（强制启用）</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={draft.mcpAuthToken}
                    onChange={(e) =>
                      setDraft({ ...draft, mcpAuthToken: e.target.value })
                    }
                    placeholder="保存或启动时自动生成 32 位随机 Token"
                    className="h-8 min-w-0 flex-1 rounded-lg border px-2.5 font-mono-code text-[11.5px] outline-none focus:border-blue-500"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => void handleCopyToken()}
                    title="复制 Token"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border cursor-pointer hover:opacity-85"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {copiedToken ? (
                      <Check className="h-3.5 w-3.5 text-emerald-500" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRegenerateToken()}
                    title="重新生成随机 Token（点击应用或保存后立即生效）"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border cursor-pointer hover:opacity-85"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </div>
                <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-muted)" }}>
                  远程 Agent 在 URL 附带{" "}
                  <code
                    className="rounded px-1 py-0.5 font-mono-code"
                    style={{
                      backgroundColor: "var(--bg-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    ?token=...
                  </code>
                  （亦支持 <code className="font-mono-code">Authorization: Bearer</code>
                  ）即可鉴权；切回仅本机后无需携带 Token。
                </p>
              </div>
            )}
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">MCP 监听端口</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                同时提供 Streamable HTTP (/mcp) 与 Legacy SSE (/sse)，关闭开关即零开销
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="number"
                min={1024}
                max={65535}
                value={draft.mcpPort}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    mcpPort: parseInt(e.target.value, 10) || 18083,
                  })
                }
                className="w-24 h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">允许 AI 主动发包</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                关闭时 AI 仅能读流量与推送到工作台；开启后 AI 发包须填写目的，并实时记入历史流量供溯源
              </div>
            </div>
            <ToggleSwitch
              checked={draft.mcpAllowSend}
              disabled={mcpBusy}
              onChange={(v) =>
                applyMcpInstant(
                  draft.mcpEnabled,
                  effectiveBindHost,
                  draft.mcpPort,
                  draft.mcpAuthToken,
                  v
                )
              }
            />
          </div>

          {/* Endpoint + Client Config Modal Trigger Bar */}
          <div
            className="rounded-lg border p-3 space-y-2.5"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[11.5px] font-mono-code truncate"
                style={{ color: "var(--text-primary)" }}
                title={previewHttpUrl}
              >
                {previewHttpUrl}
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => onOpenMcpConfig(mcpConfigDirty)}
                  className="h-7 px-2.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
                  style={{
                    backgroundColor: "var(--accent)",
                    color: "var(--accent-fg)",
                  }}
                >
                  <Code2 className="w-3 h-3" />
                  客户端配置
                </button>
                <button
                  type="button"
                  onClick={() => void copyQuickHttpSnippet()}
                  className="h-7 px-2.5 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-strong)",
                  }}
                >
                  {copiedMcp ? (
                    <Check className="w-3 h-3 text-emerald-500" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  复制 HTTP
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {MCP_TOOLS.map((tool) => (
                <span
                  key={tool}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-mono-code border"
                  style={{
                    backgroundColor: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {tool}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* Card 3: Zero-Config Chrome, CA & Memory */}
        <section
          className="rounded-xl border p-5 space-y-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2 text-xs font-semibold">
            <Shield className="w-4 h-4" style={{ color: "var(--accent)" }} />
            免配置 Chrome、CA 证书与内存策略
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Chrome 可执行文件路径（留空自动检测）
            </label>
            <input
              value={draft.chromePath}
              onChange={(e) => setDraft({ ...draft, chromePath: e.target.value })}
              placeholder={
                status.detectedChromePath ||
                "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
              }
              className="w-full h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
            <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              已检测到本机 Chrome：{status.detectedChromePath ?? "未检测到，请手动填写路径"}
            </p>
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">默认保留隔离 Chrome 登录态</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                关闭时每次拉起全新的干净临时目录，退出 Relay 时自动销毁
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleClearChromeSession}
                className="h-7 px-2.5 rounded-md border text-[11px] inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
                style={{
                  borderColor: "var(--border-strong)",
                  color: "var(--text-secondary)",
                }}
              >
                <Trash2 className="w-3 h-3" />
                清理缓存
              </button>
              <ToggleSwitch
                checked={draft.chromeKeepSession}
                onChange={(v) => setDraft({ ...draft, chromeKeepSession: v })}
              />
            </div>
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">导出 Relay Root CA 证书</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                免配置 Chrome 无需装证书；给小程序或安卓抓 HTTPS 时可导出此证书信任
              </div>
            </div>
            <button
              type="button"
              onClick={handleExportCa}
              className="h-8 px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 cursor-pointer hover:opacity-90 shrink-0"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-strong)",
              }}
            >
              <Download className="w-3.5 h-3.5" />
              导出 .crt
            </button>
          </div>

          <div
            className="pt-3.5 border-t flex items-center justify-between gap-4"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div>
              <div className="text-xs font-medium">内存保留最大流量条数</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                超出上限自动淘汰最旧记录，退出软件后全部清空不落盘
              </div>
            </div>
            <input
              type="number"
              min={200}
              max={50000}
              value={draft.maxHistory}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  maxHistory: Math.max(200, parseInt(e.target.value, 10) || 5000),
                })
              }
              className="w-24 h-8 px-2.5 rounded-lg border text-xs font-mono-code outline-none shrink-0"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
        </section>

        {/* Card 4: Appearance */}
        <section
          className="rounded-xl border p-5 flex items-center justify-between gap-4"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2.5">
            <Palette className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
            <div>
              <div className="text-xs font-semibold">外观主题</div>
              <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
                支持浅色、深色或自动跟随 Windows 主题
              </div>
            </div>
          </div>
          <div
            className="inline-flex p-0.5 rounded-lg border shrink-0"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {(
              [
                { id: "light", label: "浅色" },
                { id: "dark", label: "深色" },
                { id: "system", label: "跟随系统" },
              ] as { id: ThemeMode; label: string }[]
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setDraft({ ...draft, theme: t.id })}
                className="px-3 py-1 rounded-md text-xs font-medium cursor-pointer"
                style={{
                  backgroundColor: draft.theme === t.id ? "var(--bg-surface)" : "transparent",
                  color:
                    draft.theme === t.id ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
