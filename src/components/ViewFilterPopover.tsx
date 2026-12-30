import React from "react";
import { X, RotateCcw } from "lucide-react";
import type { ViewFilterState } from "../types";
import { DEFAULT_VIEW_FILTER } from "../lib/filterEngine";

interface ViewFilterPopoverProps {
  open: boolean;
  value: ViewFilterState;
  onChange: (next: ViewFilterState) => void;
  onClose: () => void;
}

export const ViewFilterPopover: React.FC<ViewFilterPopoverProps> = ({
  open,
  value,
  onChange,
  onClose,
}) => {
  if (!open) return null;

  return (
    <div
      className="absolute right-0 top-9 z-40 w-[400px] rounded-xl border shadow-xl p-4 space-y-3"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-strong)",
      }}
    >
      <div className="flex items-center justify-between">
        <div>
          <div className="text-xs font-semibold">展示筛选器（只控显示，不删原包）</div>
          <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>
            临时聚焦目标流量，重置后已抓包记录依然完整保留
          </div>
        </div>
        <button
          onClick={onClose}
          className="p-1 rounded hover:opacity-80 cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex items-center justify-between">
        <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
          筛选模式
        </span>
        <div
          className="inline-flex p-0.5 rounded-lg border"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: "var(--border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() => onChange({ ...value, mode: "hide" })}
            className="px-2.5 py-0.5 rounded-md text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: value.mode === "hide" ? "var(--bg-surface)" : "transparent",
              color: value.mode === "hide" ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            屏蔽内容
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...value, mode: "onlyShow" })}
            className="px-2.5 py-0.5 rounded-md text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: value.mode === "onlyShow" ? "var(--bg-surface)" : "transparent",
              color: value.mode === "onlyShow" ? "var(--text-primary)" : "var(--text-secondary)",
            }}
          >
            只展示
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              Hostname
            </label>
            <input
              value={value.host}
              onChange={(e) => onChange({ ...value, host: e.target.value })}
              placeholder="如 *.target.com"
              className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              状态码
            </label>
            <input
              value={value.statusCodes}
              onChange={(e) => onChange({ ...value, statusCodes: e.target.value })}
              placeholder="如 200, 301-302, 5xx"
              className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            URL 路径（支持 * 通配）
          </label>
          <input
            value={value.path}
            onChange={(e) => onChange({ ...value, path: e.target.value })}
            placeholder="例如 /api/*, /admin"
            className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-strong)",
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              文件后缀
            </label>
            <input
              value={value.extensions}
              onChange={(e) => onChange({ ...value, extensions: e.target.value })}
              placeholder="如 .js, .json"
              className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              响应类型
            </label>
            <input
              value={value.contentType}
              onChange={(e) => onChange({ ...value, contentType: e.target.value })}
              placeholder="如 json, html"
              className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-strong)",
              }}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
            关键字
          </label>
          <input
            value={value.keyword}
            onChange={(e) => onChange({ ...value, keyword: e.target.value })}
            placeholder="匹配 URL / 方法 / 响应类型"
            className="w-full h-7 px-2 rounded-md border text-xs outline-none focus:border-blue-500"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-strong)",
            }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between pt-1">
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_VIEW_FILTER })}
          className="inline-flex items-center gap-1 text-xs hover:opacity-80 cursor-pointer"
          style={{ color: "var(--text-secondary)" }}
        >
          <RotateCcw className="w-3 h-3" />
          重置筛选
        </button>
        <button
          type="button"
          onClick={onClose}
          className="px-3 py-1 rounded-md text-xs font-medium cursor-pointer"
          style={{
            backgroundColor: "var(--accent)",
            color: "var(--accent-fg)",
          }}
        >
          完成
        </button>
      </div>
    </div>
  );
};
