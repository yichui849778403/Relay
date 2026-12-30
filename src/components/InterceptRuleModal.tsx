import React, { useState } from "react";
import { X } from "lucide-react";
import type { ConditionalBehavior, InterceptRuleConfig } from "../types";

interface InterceptRuleModalProps {
  open: boolean;
  rule: InterceptRuleConfig;
  onClose: () => void;
  onSave: (next: InterceptRuleConfig) => void;
}

function joinCsv(list: string[]): string {
  return list.join(", ");
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export const InterceptRuleModal: React.FC<InterceptRuleModalProps> = ({
  open,
  rule,
  onClose,
  onSave,
}) => {
  const [behavior, setBehavior] = useState<ConditionalBehavior>(rule.behavior);
  const [includeHosts, setIncludeHosts] = useState(joinCsv(rule.includeHosts));
  const [excludeHosts, setExcludeHosts] = useState(joinCsv(rule.excludeHosts));
  const [includePaths, setIncludePaths] = useState(joinCsv(rule.includePaths));
  const [excludePaths, setExcludePaths] = useState(joinCsv(rule.excludePaths));
  const [includeExts, setIncludeExts] = useState(joinCsv(rule.includeExtensions));
  const [excludeExts, setExcludeExts] = useState(joinCsv(rule.excludeExtensions));
  const [excludeMethods, setExcludeMethods] = useState(joinCsv(rule.excludeMethods));

  if (!open) return null;

  const handleClear = () => {
    setIncludeHosts("");
    setExcludeHosts("");
    setIncludePaths("");
    setExcludePaths("");
    setIncludeExts("");
    setExcludeExts("");
    setExcludeMethods("OPTIONS");
  };

  const handleSave = () => {
    onSave({
      behavior,
      includeHosts: splitCsv(includeHosts),
      excludeHosts: splitCsv(excludeHosts),
      includePaths: splitCsv(includePaths),
      excludePaths: splitCsv(excludePaths),
      includeExtensions: splitCsv(includeExts),
      excludeExtensions: splitCsv(excludeExts),
      excludeContentTypes: [],
      excludeMethods: splitCsv(excludeMethods).map((m) => m.toUpperCase()),
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div
        className="w-full max-w-xl rounded-xl border shadow-2xl flex flex-col max-h-[88vh]"
        style={{
          backgroundColor: "var(--bg-surface)",
          borderColor: "var(--border-strong)",
        }}
      >
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <div>
            <h2 className="text-sm font-semibold">条件劫持规则（决定拦谁）</h2>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
              仅在「条件劫持」模式下生效；仍遵循采集过滤器（已排除的静态资源与杂音不会触发劫持）。
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:opacity-80 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          <div className="flex flex-col items-start gap-2">
            <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              命中条件后的行为
            </label>
            <div
              className="inline-flex p-0.5 rounded-lg border"
              style={{
                backgroundColor: "var(--bg-subtle)",
                borderColor: "var(--border-subtle)",
              }}
            >
              <button
                type="button"
                onClick={() => setBehavior("matchOnly")}
                className="px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: behavior === "matchOnly" ? "var(--bg-surface)" : "transparent",
                  color: behavior === "matchOnly" ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                仅劫持匹配请求（推荐）
              </button>
              <button
                type="button"
                onClick={() => setBehavior("switchToManual")}
                className="px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor:
                    behavior === "switchToManual" ? "var(--bg-surface)" : "transparent",
                  color:
                    behavior === "switchToManual" ? "var(--text-primary)" : "var(--text-secondary)",
                }}
              >
                命中后切换为全部手动劫持
              </button>
            </div>
            <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
              {behavior === "matchOnly"
                ? "只有符合下方条件的请求会停在劫持队列等你改包放行，其余请求自动放行不卡页面。"
                : "一旦命中下方条件，立即切到全局手动劫持，后续所有请求均逐步手动放行。"}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                包含 Hostname
              </label>
              <input
                value={includeHosts}
                onChange={(e) => setIncludeHosts(e.target.value)}
                placeholder="例如 api.example.com, *.target.cn"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                排除 Hostname
              </label>
              <input
                value={excludeHosts}
                onChange={(e) => setExcludeHosts(e.target.value)}
                placeholder="例如 static.example.com"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                包含 URL 路径
              </label>
              <input
                value={includePaths}
                onChange={(e) => setIncludePaths(e.target.value)}
                placeholder="例如 /login, /api/user"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                排除 URL 路径
              </label>
              <input
                value={excludePaths}
                onChange={(e) => setExcludePaths(e.target.value)}
                placeholder="例如 /ping, /health"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                包含文件后缀
              </label>
              <input
                value={includeExts}
                onChange={(e) => setIncludeExts(e.target.value)}
                placeholder="例如 .php, .do"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                排除文件后缀
              </label>
              <input
                value={excludeExts}
                onChange={(e) => setExcludeExts(e.target.value)}
                placeholder="例如 .js, .css"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              排除 HTTP 方法（默认排除 OPTIONS 预检）
            </label>
            <input
              value={excludeMethods}
              onChange={(e) => setExcludeMethods(e.target.value)}
              placeholder="例如 OPTIONS, HEAD"
              className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            type="button"
            onClick={handleClear}
            className="text-xs px-2.5 py-1.5 rounded-lg hover:opacity-80 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            清空规则
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs border cursor-pointer"
              style={{
                borderColor: "var(--border-strong)",
                color: "var(--text-secondary)",
              }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              style={{
                backgroundColor: "var(--accent)",
                color: "var(--accent-fg)",
              }}
            >
              保存规则
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
