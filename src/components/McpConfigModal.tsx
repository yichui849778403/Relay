import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Copy,
  ShieldCheck,
  X,
} from "lucide-react";

interface McpConfigModalProps {
  open: boolean;
  bindHost: string;
  port: number;
  running: boolean;
  authRequired: boolean;
  authToken: string;
  lanIps: string[];
  configPendingApply?: boolean;
  showGoToSettings?: boolean;
  onGoToSettings?: () => void;
  onClose: () => void;
}

function formatUrlHost(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export const McpConfigModal: React.FC<McpConfigModalProps> = ({
  open,
  bindHost,
  port,
  running,
  authRequired,
  authToken,
  lanIps,
  configPendingApply = false,
  showGoToSettings = false,
  onGoToSettings,
  onClose,
}) => {
  const [mode, setMode] = useState<"http" | "sse">("http");
  const [selectedLanIp, setSelectedLanIp] = useState<string>("");
  const [showFirewallTip, setShowFirewallTip] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedFw, setCopiedFw] = useState(false);

  useEffect(() => {
    if (open) {
      setSelectedLanIp(lanIps[0] ?? "");
      setShowFirewallTip(false);
      setCopied(false);
      setCopiedFw(false);
    }
  }, [open, lanIps]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    if (open) window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isWildcardBind = bindHost === "0.0.0.0" || bindHost === "::";
  const displayHost = authRequired
    ? isWildcardBind
      ? selectedLanIp || lanIps[0] || "<本机局域网IP>"
      : bindHost
    : bindHost || "127.0.0.1";

  const tokenQuery = authRequired
    ? `?token=${authToken || "<开启MCP后自动生成>"}`
    : "";

  const baseUrl = `http://${formatUrlHost(displayHost)}:${port}`;

  const httpConfig = JSON.stringify(
    {
      mcpServers: {
        relay: {
          url: `${baseUrl}/mcp${tokenQuery}`,
        },
      },
    },
    null,
    2
  );

  const sseConfig = JSON.stringify(
    {
      mcpServers: {
        relay: {
          type: "sse",
          url: `${baseUrl}/sse${tokenQuery}`,
        },
      },
    },
    null,
    2
  );

  const currentJson = mode === "http" ? httpConfig : sseConfig;
  const fwCommand = `New-NetFirewallRule -DisplayName "Relay MCP" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`;

  const copyText = async (text: string, onDone: () => void) => {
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
    onDone();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      onMouseDown={onClose}
    >
      <div
        className="w-full max-w-[640px] rounded-xl border p-5 shadow-2xl"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-strong)",
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center flex-wrap gap-2">
              <h2 className="text-sm font-semibold" style={{ color: "var(--text-primary)" }}>
                MCP 客户端配置
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                  running
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "bg-slate-500/10 text-slate-500 dark:text-slate-400"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    running ? "bg-emerald-500" : "bg-slate-400"
                  }`}
                />
                {running ? "运行中" : "未启动"}
              </span>
              {authRequired && (
                <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  局域网 · Token 鉴权
                </span>
              )}
            </div>
            <p className="mt-1 font-mono-code text-[11px]" style={{ color: "var(--text-secondary)" }}>
              当前监听：{bindHost}:{port}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md cursor-pointer hover:opacity-80"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {configPendingApply && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              监听地址、端口或 Token 在设置中有未应用的更改，请点击「应用配置」或「保存配置」使其生效。
            </span>
          </div>
        )}

        {/* Controls row: Transport tabs + optional LAN IP select */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
          <div
            className="flex min-w-[260px] flex-1 gap-1 rounded-lg p-1 border"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <button
              type="button"
              onClick={() => setMode("http")}
              className="flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition cursor-pointer"
              style={{
                backgroundColor: mode === "http" ? "var(--bg-surface)" : "transparent",
                color: mode === "http" ? "var(--text-primary)" : "var(--text-secondary)",
                boxShadow: mode === "http" ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
              }}
            >
              Streamable HTTP（推荐）
            </button>
            <button
              type="button"
              onClick={() => setMode("sse")}
              className="flex-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium transition cursor-pointer"
              style={{
                backgroundColor: mode === "sse" ? "var(--bg-surface)" : "transparent",
                color: mode === "sse" ? "var(--text-primary)" : "var(--text-secondary)",
                boxShadow: mode === "sse" ? "0 1px 2px rgba(0,0,0,0.06)" : "none",
              }}
            >
              Legacy SSE
            </button>
          </div>

          {authRequired && isWildcardBind && lanIps.length > 0 && (
            <label
              className="flex shrink-0 items-center gap-1.5 text-xs"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="whitespace-nowrap">访问 IP</span>
              <select
                value={selectedLanIp || lanIps[0]}
                onChange={(e) => setSelectedLanIp(e.target.value)}
                className="h-8 rounded-lg border px-2.5 font-mono-code text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                  color: "var(--text-primary)",
                }}
              >
                {lanIps.map((ip, idx) => (
                  <option key={ip} value={ip}>
                    {ip}
                    {idx === 0 ? "（推荐）" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {/* JSON preview */}
        <pre className="mt-3 overflow-x-auto rounded-lg border border-slate-800 bg-slate-950 px-4 py-3.5 font-mono-code text-[12px] leading-relaxed text-emerald-300">
          {currentJson}
        </pre>

        {/* Context hint / collapsible firewall helper */}
        {authRequired ? (
          <div
            className="mt-3 rounded-lg border px-3 py-2 text-[11px]"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="truncate">
                  已通过 <code className="font-mono-code">?token=...</code> 鉴权（亦支持{" "}
                  <code className="font-mono-code">Authorization: Bearer</code>）
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowFirewallTip((v) => !v)}
                className="inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap font-medium cursor-pointer hover:opacity-80"
                style={{ color: "var(--accent)" }}
              >
                <span>防火墙放行命令</span>
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${
                    showFirewallTip ? "rotate-180" : ""
                  }`}
                />
              </button>
            </div>

            {showFirewallTip && (
              <div
                className="mt-2 space-y-1.5 border-t pt-2"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: "var(--text-muted)" }}>
                    若局域网其他机器连不通，请以管理员运行 PowerShell 放行入站端口：
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      copyText(fwCommand, () => {
                        setCopiedFw(true);
                        setTimeout(() => setCopiedFw(false), 1600);
                      })
                    }
                    className="inline-flex h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 text-[11px] font-medium cursor-pointer hover:opacity-90"
                    style={{
                      backgroundColor: "var(--bg-surface)",
                      borderColor: "var(--border-strong)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {copiedFw ? (
                      <Check className="h-3 w-3 text-emerald-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                    <span>{copiedFw ? "已复制" : "复制命令"}</span>
                  </button>
                </div>
                <pre className="whitespace-pre-wrap break-all rounded-md bg-slate-900 px-2.5 py-2 font-mono-code text-[11px] leading-relaxed text-slate-200">
                  {fwCommand}
                </pre>
              </div>
            )}
          </div>
        ) : (
          <div
            className="mt-3 flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-[11px]"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            <span className="min-w-0">
              Agent 在局域网其他机器上？可切换为局域网监听（带 Token 鉴权）
            </span>
            {showGoToSettings && onGoToSettings && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onGoToSettings();
                }}
                className="shrink-0 whitespace-nowrap font-medium cursor-pointer hover:underline"
                style={{ color: "var(--accent)" }}
              >
                前往设置
              </button>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="mt-4 flex items-center justify-between gap-4">
          <span
            className="min-w-0 truncate text-[11px]"
            style={{ color: "var(--text-muted)" }}
            title="relay_status / relay_list_traffic / relay_search_traffic / relay_get_packet / relay_push_to_workbench / relay_send_request"
          >
            暴露 6 个工具：status / list_traffic / search_traffic / get_packet / push_to_workbench / send_request
          </span>
          <button
            type="button"
            onClick={() =>
              copyText(currentJson, () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              })
            }
            className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3.5 text-xs font-medium cursor-pointer transition hover:opacity-90"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-fg)",
            }}
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" />
                <span>一键复制 JSON</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
