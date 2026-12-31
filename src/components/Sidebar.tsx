import React from "react";
import {
  Activity,
  FlaskConical,
  Moon,
  Settings,
  Sun,
  Monitor,
} from "lucide-react";
import type { NavPage, ThemeMode } from "../types";

interface SidebarProps {
  activePage: NavPage;
  onSelectPage: (page: NavPage) => void;
  proxyRunning: boolean;
  mcpRunning: boolean;
  mcpBindHost: string;
  mcpPort: number;
  mcpAuthRequired: boolean;
  pendingIntercepts: number;
  workbenchUnread: boolean;
  theme: ThemeMode;
  onCycleTheme: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onSelectPage,
  proxyRunning,
  mcpRunning,
  mcpBindHost,
  mcpPort,
  mcpAuthRequired,
  pendingIntercepts,
  workbenchUnread,
  theme,
  onCycleTheme,
}) => {
  const navItems: {
    id: NavPage;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    dotColor?: string;
    bottomDotColor?: string;
  }[] = [
    {
      id: "proxy",
      label: proxyRunning ? "抓包（代理监听中）" : "抓包",
      icon: <Activity className="w-[18px] h-[18px]" />,
      badge: pendingIntercepts > 0 ? pendingIntercepts : undefined,
      bottomDotColor: proxyRunning ? "bg-emerald-500" : undefined,
    },
    {
      id: "workbench",
      label: workbenchUnread ? "重放 / Fuzz（收到 AI 推送的新标签）" : "重放 / Fuzz",
      icon: <FlaskConical className="w-[18px] h-[18px]" />,
      dotColor: workbenchUnread ? "bg-violet-500" : undefined,
    },
    {
      id: "settings",
      label: mcpRunning
        ? `设置（MCP 运行中 ${mcpBindHost}:${mcpPort}${mcpAuthRequired ? " · LAN" : ""}）`
        : "设置",
      icon: <Settings className="w-[18px] h-[18px]" />,
      bottomDotColor: mcpRunning ? "bg-violet-500" : undefined,
    },
  ];

  const themeIcon =
    theme === "dark" ? (
      <Moon className="w-[16px] h-[16px]" />
    ) : theme === "light" ? (
      <Sun className="w-[16px] h-[16px]" />
    ) : (
      <Monitor className="w-[16px] h-[16px]" />
    );

  const themeTitle =
    theme === "dark"
      ? "当前：深色主题（点击切换）"
      : theme === "light"
        ? "当前：浅色主题（点击切换）"
        : "当前：跟随系统（点击切换）";

  return (
    <aside
      className="w-[56px] shrink-0 h-full flex flex-col items-center py-3 select-none border-r"
      style={{
        backgroundColor: "var(--bg-surface)",
        borderColor: "var(--border-subtle)",
      }}
    >
      {/* Primary Nav */}
      <nav className="flex-1 flex flex-col gap-1.5 w-full px-2">
        {navItems.map((item) => {
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              onClick={() => onSelectPage(item.id)}
              title={item.label}
              className="relative w-10 h-10 rounded-lg flex items-center justify-center transition-colors cursor-pointer"
              style={{
                backgroundColor: active ? "var(--accent-soft)" : "transparent",
                color: active ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              {item.icon}
              {item.badge !== undefined && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-amber-500 text-white text-[10px] font-semibold flex items-center justify-center leading-none">
                  {item.badge > 99 ? "99+" : item.badge}
                </span>
              )}
              {item.badge === undefined && item.dotColor && (
                <span
                  className={`absolute top-1 right-1 w-2 h-2 rounded-full ${item.dotColor}`}
                />
              )}
              {item.bottomDotColor && (
                <span
                  className={`absolute bottom-1 right-1 w-2 h-2 rounded-full ${item.bottomDotColor}`}
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Theme Toggle */}
      <button
        onClick={onCycleTheme}
        title={themeTitle}
        className="w-9 h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer hover:opacity-90"
        style={{
          color: "var(--text-secondary)",
          backgroundColor: "var(--bg-subtle)",
        }}
      >
        {themeIcon}
      </button>
    </aside>
  );
};
