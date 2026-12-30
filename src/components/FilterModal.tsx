import React, { useState } from "react";
import { X, RotateCcw } from "lucide-react";
import type { CaptureFilterConfig } from "../types";

interface FilterModalProps {
  open: boolean;
  config: CaptureFilterConfig;
  onClose: () => void;
  onSave: (next: CaptureFilterConfig) => void;
}

const DEFAULT_EXTS = [
  ".css", ".jpg", ".jpeg", ".png", ".gif", ".svg", ".ico", ".webp", ".bmp",
  ".woff", ".woff2", ".ttf", ".eot", ".mp3", ".mp4", ".flv", ".avi", ".aac",
  ".ogg", ".pdf", ".doc", ".docx", ".ppt", ".pptx", ".zip",
];

const DEFAULT_CTS = [
  "image/*",
  "audio/*",
  "video/*",
  "font/*",
  "application/pdf",
  "application/msword",
  "application/x-ppt",
  "application/x-ico",
  "application/zip",
];

function joinCsv(list: string[]): string {
  return list.join(", ");
}

function splitCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const TagEditor: React.FC<{
  label: string;
  tags: string[];
  placeholder: string;
  onChange: (next: string[]) => void;
}> = ({ label, tags, placeholder, onChange }) => {
  const [input, setInput] = useState("");

  const commit = () => {
    const parts = splitCsv(input);
    if (parts.length === 0) return;
    const merged = Array.from(new Set([...tags, ...parts]));
    onChange(merged);
    setInput("");
  };

  return (
    <div className="space-y-1.5">
      <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
        {label}
      </label>
      <div
        className="rounded-lg border p-2 flex flex-wrap gap-1.5 min-h-[42px] items-center"
        style={{
          backgroundColor: "var(--bg-canvas)",
          borderColor: "var(--border-strong)",
        }}
      >
        {tags.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11.5px] font-mono-code border"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {t}
            <button
              type="button"
              onClick={() => onChange(tags.filter((x) => x !== t))}
              className="opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              commit();
            }
          }}
          onBlur={commit}
          placeholder={placeholder}
          className="flex-1 min-w-[120px] bg-transparent outline-none text-xs px-1"
          style={{ color: "var(--text-primary)" }}
        />
      </div>
    </div>
  );
};

export const FilterModal: React.FC<FilterModalProps> = ({
  open,
  config,
  onClose,
  onSave,
}) => {
  const [draft, setDraft] = useState<CaptureFilterConfig>(config);
  const [includeHosts, setIncludeHosts] = useState(joinCsv(config.includeHosts));
  const [excludeHosts, setExcludeHosts] = useState(joinCsv(config.excludeHosts));
  const [includePaths, setIncludePaths] = useState(joinCsv(config.includePaths));
  const [excludePaths, setExcludePaths] = useState(joinCsv(config.excludePaths));
  const [includeExts, setIncludeExts] = useState(joinCsv(config.includeExtensions));
  const [excludeMethods, setExcludeMethods] = useState(joinCsv(config.excludeMethods));

  if (!open) return null;

  const handleReset = () => {
    const def: CaptureFilterConfig = {
      enabled: true,
      blockBrowserNoise: true,
      blockStaticJs: false,
      includeHosts: [],
      excludeHosts: [],
      includePaths: [],
      excludePaths: [],
      includeExtensions: [],
      excludeExtensions: [...DEFAULT_EXTS],
      excludeContentTypes: [...DEFAULT_CTS],
      excludeMethods: [],
    };
    setDraft(def);
    setIncludeHosts("");
    setExcludeHosts("");
    setIncludePaths("");
    setExcludePaths("");
    setIncludeExts("");
    setExcludeMethods("");
  };

  const handleSave = () => {
    onSave({
      ...draft,
      includeHosts: splitCsv(includeHosts),
      excludeHosts: splitCsv(excludeHosts),
      includePaths: splitCsv(includePaths),
      excludePaths: splitCsv(excludePaths),
      includeExtensions: splitCsv(includeExts),
      excludeMethods: splitCsv(excludeMethods).map((m) => m.toUpperCase()),
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div
        className="w-full max-w-2xl rounded-xl border shadow-2xl flex flex-col max-h-[88vh]"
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
            <h2 className="text-sm font-semibold">采集过滤器（决定抓不抓）</h2>
            <p className="text-[11.5px] mt-0.5" style={{ color: "var(--text-secondary)" }}>
              命中排除规则的流量会直接原样放行：不记入历史、不占内存、也不会触发手动劫持。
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
          {/* Quick switches */}
          <div
            className="grid grid-cols-3 gap-2.5 p-3 rounded-lg border"
            style={{
              backgroundColor: "var(--bg-subtle)",
              borderColor: "var(--border-subtle)",
            }}
          >
            <label className="flex items-center gap-2 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                className="accent-blue-600"
              />
              <span>启用采集过滤</span>
            </label>
            <label
              className="flex items-center gap-2 cursor-pointer text-xs"
              title="自动跳过 Chrome 后台遥测域名（gvt2.com / googleapis.com 等）"
            >
              <input
                type="checkbox"
                checked={draft.blockBrowserNoise}
                onChange={(e) => setDraft({ ...draft, blockBrowserNoise: e.target.checked })}
                className="accent-blue-600"
              />
              <span>屏蔽 Chrome 杂音</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer text-xs">
              <input
                type="checkbox"
                checked={draft.blockStaticJs}
                onChange={(e) => setDraft({ ...draft, blockStaticJs: e.target.checked })}
                className="accent-blue-600"
              />
              <span>过滤静态 JS</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                仅采集 Hostname（留空表示全部）
              </label>
              <input
                value={includeHosts}
                onChange={(e) => setIncludeHosts(e.target.value)}
                placeholder="例如 *.target.com, 192.168.1.10"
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
                placeholder="多个用逗号分隔，例如 *.cdn.com"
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
                placeholder="例如 /api/, /admin"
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
                placeholder="例如 /heartbeat, /metrics"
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
                placeholder="留空不限，例如 .php, .jsp, .do"
                className="w-full h-8 px-2.5 rounded-lg border text-xs outline-none focus:border-blue-500"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-strong)",
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                排除 HTTP 方法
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

          <TagEditor
            label="排除文件后缀（输入后按回车添加）"
            tags={draft.excludeExtensions}
            placeholder="输入如 .map 后回车"
            onChange={(next) => setDraft({ ...draft, excludeExtensions: next })}
          />

          <TagEditor
            label="排除响应 Content-Type"
            tags={draft.excludeContentTypes}
            placeholder="输入如 image/* 后回车"
            onChange={(next) => setDraft({ ...draft, excludeContentTypes: next })}
          />
        </div>

        <div
          className="px-5 py-3 border-t flex items-center justify-between"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1.5 rounded-lg hover:opacity-80 cursor-pointer"
            style={{ color: "var(--text-secondary)" }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            恢复默认预设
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
              保存生效
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
