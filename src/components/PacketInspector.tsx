import React, { useMemo, useState } from "react";
import {
  Check,
  Code2,
  Copy,
  FlaskConical,
  Sparkles,
  Terminal,
  WrapText,
} from "lucide-react";
import type { HttpRecordDetail } from "../types";
import { buildCurlCommand, formatBytes, tryBeautifyHttp } from "../lib/httpFormat";
import { HttpEditor } from "./HttpEditor";
import { HexViewer } from "./HexViewer";

interface PacketInspectorProps {
  detail: HttpRecordDetail | null;
  loading?: boolean;
  onSendToWorkbench: (payload: {
    rawHttp: string;
    host: string;
    port: number;
    useHttps: boolean;
    title: string;
    note?: string | null;
  }) => void;
}

export const PacketInspector: React.FC<PacketInspectorProps> = ({
  detail,
  loading,
  onSendToWorkbench,
}) => {
  const [reqMode, setReqMode] = useState<"raw" | "pretty" | "hex">("raw");
  const [resMode, setResMode] = useState<"raw" | "pretty" | "hex">("raw");
  const [wrap, setWrap] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const reqDisplay = useMemo(() => {
    if (!detail) return "";
    return reqMode === "pretty" ? tryBeautifyHttp(detail.requestRaw) : detail.requestRaw;
  }, [detail, reqMode]);

  const resDisplay = useMemo(() => {
    if (!detail) return "";
    return resMode === "pretty" ? tryBeautifyHttp(detail.responseRaw) : detail.responseRaw;
  }, [detail, resMode]);

  const doCopy = (key: string, text: string) => {
    navigator.clipboard.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1300);
  };

  const handleSendWorkbench = () => {
    if (!detail) return;
    const s = detail.summary;
    onSendToWorkbench({
      rawHttp: detail.requestRaw,
      host: s.host,
      port: s.port,
      useHttps: s.scheme === "https",
      title: `${s.method} ${s.path.split("?")[0].slice(0, 22)}`,
      note: s.purpose ?? null,
    });
  };

  if (!detail) {
    return (
      <div
        className="h-full flex items-center justify-center text-xs select-none"
        style={{ color: "var(--text-muted)", backgroundColor: "var(--code-bg)" }}
      >
        {loading ? "加载报文中..." : "选择上方任意一条流量查看请求与响应详情"}
      </div>
    );
  }

  const s = detail.summary;
  const statusColor =
    s.status == null
      ? "text-rose-500"
      : s.status >= 200 && s.status < 300
        ? "text-emerald-500"
        : s.status >= 300 && s.status < 400
          ? "text-amber-500"
          : "text-rose-500";

  return (
    <div className="h-full flex flex-col min-h-0 overflow-hidden">
      {s.purpose && (
        <div
          className="px-3 py-1.5 border-b flex items-center gap-2 shrink-0 text-xs"
          style={{
            backgroundColor: "rgba(139, 92, 246, 0.08)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <span className="shrink-0 px-1.5 py-0.5 rounded text-[10.5px] leading-none font-semibold bg-violet-500/15 text-violet-600 dark:text-violet-400">
            AI 发包目的
          </span>
          <span
            className="select-text break-all"
            style={{ color: "var(--text-primary)" }}
          >
            {s.purpose}
          </span>
        </div>
      )}
      <div
        className="flex-1 min-h-0 grid grid-cols-2 divide-x overflow-hidden"
        style={{ borderColor: "var(--border-subtle)" }}
      >
      {/* Request Panel */}
      <div className="flex flex-col min-w-0 min-h-0 overflow-hidden">
        <div
          className="h-9 px-3 border-b flex items-center justify-between shrink-0 gap-2"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold">请求</span>
            <span className="text-[11px] font-mono-code" style={{ color: "var(--text-muted)" }}>
              {formatBytes(s.reqSize)}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setReqMode(reqMode === "pretty" ? "raw" : "pretty")}
              className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: reqMode === "pretty" ? "var(--accent-soft)" : "transparent",
                color: reqMode === "pretty" ? "var(--accent)" : "var(--text-secondary)",
              }}
              title="格式化 JSON 请求体"
            >
              <Sparkles className="w-3 h-3" />
              美化
            </button>
            <button
              onClick={() => setReqMode(reqMode === "hex" ? "raw" : "hex")}
              className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: reqMode === "hex" ? "var(--accent-soft)" : "transparent",
                color: reqMode === "hex" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Code2 className="w-3 h-3" />
              HEX
            </button>
            <button
              onClick={() => setWrap((w) => !w)}
              className="p-1 rounded cursor-pointer"
              style={{
                color: wrap ? "var(--accent)" : "var(--text-muted)",
              }}
              title="自动换行"
            >
              <WrapText className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => doCopy("req", detail.requestRaw)}
              className="p-1 rounded cursor-pointer hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
              title="复制原始请求"
            >
              {copiedKey === "req" ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              onClick={() =>
                doCopy("curl", buildCurlCommand(detail.requestRaw, s.scheme, s.host, s.port))
              }
              className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
              title="复制为 cURL 命令"
            >
              {copiedKey === "curl" ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Terminal className="w-3 h-3" />
              )}
              cURL
            </button>
            <button
              onClick={handleSendWorkbench}
              className="ml-1 px-2.5 py-1 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-opacity hover:opacity-90"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
              title="一键发送到重放 / Fuzz 工作台"
            >
              <FlaskConical className="w-3 h-3" />
              重放 / Fuzz
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {reqMode === "hex" ? (
            <HexViewer base64={detail.requestRawB64} fallbackText={detail.requestRaw} />
          ) : (
            <HttpEditor value={reqDisplay} readOnly lineWrap={wrap} />
          )}
        </div>
      </div>

      {/* Response Panel */}
      <div
        className="flex flex-col min-w-0 min-h-0 overflow-hidden"
        style={{ borderColor: "var(--border-subtle)" }}
      >
        <div
          className="h-9 px-3 border-b flex items-center justify-between shrink-0 gap-2"
          style={{
            backgroundColor: "var(--bg-surface)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-semibold">响应</span>
            {s.status != null ? (
              <span className={`text-[11.5px] font-mono-code font-semibold ${statusColor}`}>
                {s.status}
              </span>
            ) : (
              <span className="text-[11px] text-rose-500">失败</span>
            )}
            <span className="text-[11px] font-mono-code" style={{ color: "var(--text-muted)" }}>
              {formatBytes(s.resSize)} · {s.durationMs}ms
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              onClick={() => setResMode(resMode === "pretty" ? "raw" : "pretty")}
              className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: resMode === "pretty" ? "var(--accent-soft)" : "transparent",
                color: resMode === "pretty" ? "var(--accent)" : "var(--text-secondary)",
              }}
              title="格式化 JSON 响应体"
            >
              <Sparkles className="w-3 h-3" />
              美化
            </button>
            <button
              onClick={() => setResMode(resMode === "hex" ? "raw" : "hex")}
              className="px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1 cursor-pointer transition-colors"
              style={{
                backgroundColor: resMode === "hex" ? "var(--accent-soft)" : "transparent",
                color: resMode === "hex" ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Code2 className="w-3 h-3" />
              HEX
            </button>
            <button
              onClick={() => doCopy("res", detail.responseRaw)}
              className="p-1 rounded cursor-pointer hover:opacity-80"
              style={{ color: "var(--text-secondary)" }}
              title="复制响应报文"
            >
              {copiedKey === "res" ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              onClick={handleSendWorkbench}
              className="ml-1 px-2 py-0.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 border cursor-pointer hover:opacity-90"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-primary)",
                backgroundColor: "var(--bg-subtle)",
              }}
              title="将该条请求一键扔到重放 / Fuzz 工作台"
            >
              <FlaskConical className="w-3 h-3" />
              扔去 Fuzz
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden">
          {s.error && !detail.responseRaw ? (
            <div className="p-4 text-xs text-rose-500 font-mono-code whitespace-pre-wrap">
              请求错误：{s.error}
            </div>
          ) : resMode === "hex" ? (
            <HexViewer base64={detail.responseRawB64} fallbackText={detail.responseRaw} />
          ) : (
            <HttpEditor value={resDisplay} readOnly lineWrap={wrap} />
          )}
        </div>
      </div>
      </div>
    </div>
  );
};
