import React from "react";
import {
  Activity,
  Chrome,
  Copy,
  FlaskConical,
  Monitor,
  Moon,
  Play,
  Send,
  Settings,
  Shield,
  Square,
  Sun,
} from "lucide-react";
import type { NavPage, ProxyStatus, ThemeMode } from "../types";

interface TopBarProps {
  activePage: NavPage;
  status: ProxyStatus;
  keepChromeSession: boolean;
  pendingIntercepts: number;
  workbenchUnread: boolean;
  theme: ThemeMode;
  onSelectPage: (page: NavPage) => void;
  onToggleSettings: () => void;
  onToggleProxy: () => void;
  onLaunchChrome: () => void;
  onToggleKeepChromeSession: () => void;
  onToggleMcp: () => void;
  onOpenMcpConfig: () => void;
  onToggleAllowSend: () => void;
  onCycleTheme: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activePage,
  status,
  keepChromeSession,
  pendingIntercepts,
  workbenchUnread,
  theme,
  onSelectPage,
  onToggleSettings,
  onToggleProxy,
  onLaunchChrome,
  onToggleKeepChromeSession,
  onToggleMcp,
  onOpenMcpConfig,
  onToggleAllowSend,
  onCycleTheme,
}) => {
  const isLoopbackProxy =
    status.listenHost === "127.0.0.1" || status.listenHost === "::1";

  const themeTitle =
    theme === "light"
      ? "主题：浅色（点击切换深色）"
      : theme === "dark"
        ? "主题：深色（点击切换跟随系统）"
        : "主题：跟随系统（点击切换浅色）";

  const settingsActive = activePage === "settings";

  return (
    <header
      className="relative z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b px-3 select-none"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Left: Brand Icon + 2-View Switch + Proxy Listen + Zero-Config Chrome */}
      <div className="flex min-w-0 items-center gap-1.5">
        <div
          className="mr-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-gradient-to-br from-emerald-500 to-indigo-600 text-white shadow-xs"
          title="Relay — HTTP 抓包与重放 MCP 控制台"
        >
          <svg
            viewBox="0 0 24 24"
            className="h-4 w-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M7.5 18.5V5.5h5.2a4 4 0 0 1 0 8H7.5" />
            <path d="M12.2 13.5 16.5 18.5" />
          </svg>
        </div>

        {/* Minimal 2-view toggle (matching AppPilot family layout) */}
        <div
          className="mr-0.5 flex shrink-0 rounded-lg p-0.5"
          style={{ backgroundColor: "var(--bg-subtle)" }}
        >
          <button
            type="button"
            onClick={() => onSelectPage("proxy")}
            className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition cursor-pointer ${
              activePage === "proxy"
                ? "bg-white text-zinc-900 shadow-xs dark:bg-zinc-700/80 dark:text-white"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
          >
            <Activity className="h-3.5 w-3.5 shrink-0" />
            <span>抓包</span>
            {pendingIntercepts > 0 && (
              <span className="ml-0.5 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold leading-none text-white tabular-nums">
                {pendingIntercepts > 99 ? "99+" : pendingIntercepts}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onSelectPage("workbench")}
            className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition cursor-pointer ${
              activePage === "workbench"
                ? "bg-white text-zinc-900 shadow-xs dark:bg-zinc-700/80 dark:text-white"
                : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200"
            }`}
            title={workbenchUnread ? "重放 / Fuzz（收到 AI 推送的新标签）" : "重放 / Fuzz"}
          >
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span>重放 / Fuzz</span>
            {workbenchUnread && (
              <span className="ml-0.5 h-2 w-2 shrink-0 rounded-full bg-violet-500" />
            )}
          </button>
        </div>

        {/* Proxy Start / Stop */}
        <button
          type="button"
          onClick={onToggleProxy}
          className={`inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2.5 text-xs font-medium transition cursor-pointer active:scale-[0.98] ${
            status.running
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
              : "border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:hover:bg-zinc-700/80"
          }`}
          title={
            status.running
              ? `代理监听中 (${status.listenHost}:${status.listenPort})，点击停止监听`
              : `点击启动本地代理监听 (${status.listenHost}:${status.listenPort})`
          }
        >
          {status.running ? (
            <Square className="h-2.5 w-2.5 shrink-0 fill-current" />
          ) : (
            <Play className="h-3 w-3 shrink-0 fill-current text-blue-600 dark:text-blue-400" />
          )}
          <span>{status.running ? "监听中" : "启动监听"}</span>
          <span
            className="h-3.5 w-px shrink-0"
            style={{
              backgroundColor: status.running
                ? "rgba(16, 185, 129, 0.35)"
                : "var(--border-strong)",
            }}
          />
          <span className="font-mono-code text-[11.5px] font-normal tabular-nums opacity-85">
            {isLoopbackProxy ? (
              <>
                <span className="hidden xl:inline">{status.listenHost}</span>:
                {status.listenPort}
              </>
            ) : (
              `${status.listenHost}:${status.listenPort}`
            )}
          </span>
        </button>

        {/* One-click Zero-Config Chrome */}
        <button
          type="button"
          onClick={onLaunchChrome}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 text-xs font-medium transition cursor-pointer hover:opacity-90 active:scale-[0.98]"
          style={{
            backgroundColor: "var(--accent)",
            color: "var(--accent-fg)",
          }}
          title="自动开启代理并拉起独立隔离的免证书 Chrome（不污染日常浏览器）"
        >
          <Chrome className="h-3.5 w-3.5 shrink-0" />
          <span>免配置 Chrome</span>
        </button>

        {/* Chrome Keep Session Toggle */}
        <button
          type="button"
          onClick={onToggleKeepChromeSession}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition cursor-pointer"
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
            className={`h-2 w-2 shrink-0 rounded-full transition-colors ${
              keepChromeSession ? "bg-blue-500" : "bg-zinc-400/60"
            }`}
          />
          <span>保留登录态</span>
        </button>
      </div>

      {/* Center: Family-Unified MCP Capsule + Read-Only / Allow AI Send Toggle */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div
          className="flex items-center overflow-hidden rounded-full border"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderColor: status.mcpRunning
              ? status.mcpAuthRequired
                ? "rgba(245, 158, 11, 0.4)"
                : "rgba(16, 185, 129, 0.35)"
              : "var(--border-strong)",
          }}
        >
          <button
            type="button"
            onClick={onToggleMcp}
            className={`inline-flex h-7 items-center gap-1.5 whitespace-nowrap px-2.5 text-xs font-medium transition cursor-pointer ${
              status.mcpRunning
                ? "bg-gradient-to-r from-emerald-500/15 to-violet-500/15 text-emerald-700 hover:from-emerald-500/25 hover:to-violet-500/25 dark:text-emerald-300"
                : "text-zinc-600 hover:bg-zinc-200/70 dark:text-zinc-300 dark:hover:bg-zinc-700/70"
            }`}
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
              className={`h-2 w-2 shrink-0 rounded-full ${
                status.mcpRunning
                  ? "bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.8)]"
                  : "bg-zinc-400"
              }`}
            />
            <span>{status.mcpRunning ? "MCP" : "启动 MCP"}</span>
            <span className="font-mono-code text-[11px] opacity-80">
              :{status.mcpPort}
            </span>
            {status.mcpAuthRequired && (
              <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-700 dark:text-amber-300">
                LAN
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenMcpConfig}
            title="查看并一键复制 MCP 客户端配置（HTTP / SSE / 防火墙命令）"
            className="inline-flex h-7 items-center border-l px-2 text-zinc-500 transition cursor-pointer hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Read-only / Allow AI Send Toggle (matching AppPilot & WxPilot) */}
        <button
          type="button"
          onClick={onToggleAllowSend}
          title={
            status.mcpAllowSend
              ? "当前允许 AI 主动发包（须填写目的并实时记入历史流量），点击切回只读模式"
              : "当前为只读模式（AI 仅可读取流量与推送到工作台），点击允许 AI 主动发包"
          }
          className={`inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium transition cursor-pointer ${
            status.mcpAllowSend
              ? "border-violet-500/40 bg-violet-500/15 text-violet-700 hover:bg-violet-500/25 dark:text-violet-300"
              : "border-zinc-200 bg-zinc-50 text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
          }`}
        >
          {status.mcpAllowSend ? (
            <>
              <Send className="h-3.5 w-3.5 shrink-0" />
              <span>允许 AI 发包</span>
            </>
          ) : (
            <>
              <Shield className="h-3.5 w-3.5 shrink-0" />
              <span>只读模式</span>
            </>
          )}
        </button>
      </div>

      {/* Right: Theme + Settings */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onCycleTheme}
          title={themeTitle}
          className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-600 transition cursor-pointer hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
        >
          {theme === "light" ? (
            <Sun className="h-3.5 w-3.5" />
          ) : theme === "dark" ? (
            <Moon className="h-3.5 w-3.5" />
          ) : (
            <Monitor className="h-3.5 w-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={onToggleSettings}
          title={settingsActive ? "返回工作页面" : "设置（代理监听 / MCP / 证书 / 外观）"}
          className={`inline-flex h-8 w-8 items-center justify-center rounded-md border transition cursor-pointer ${
            settingsActive
              ? "border-violet-500/45 bg-violet-500/15 text-violet-700 hover:bg-violet-500/20 dark:text-violet-300"
              : "border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700"
          }`}
        >
          <Settings className="h-3.5 w-3.5" />
        </button>
      </div>
    </header>
  );
};
