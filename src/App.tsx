import React, { useCallback, useEffect, useState } from "react";
import type {
  AppConfig,
  CaptureFilterConfig,
  HttpRecordSummary,
  InterceptItem,
  InterceptMode,
  InterceptRuleConfig,
  NavPage,
  ProxyStatus,
  ThemeMode,
  WorkbenchTab,
} from "./types";
import { api } from "./lib/tauri";
import { extractTargetFromRawHttp } from "./lib/httpFormat";
import { TopBar } from "./components/TopBar";
import { McpConfigModal } from "./components/McpConfigModal";
import { ProxyView } from "./views/ProxyView";
import { WorkbenchView } from "./views/WorkbenchView";
import { SettingsView } from "./views/SettingsView";

const SAMPLE_RAW_REQUEST = `GET / HTTP/1.1\r\nHost: example.com\r\nUser-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) Relay/0.1\r\nAccept: */*\r\nConnection: close\r\n\r\n`;

function createEmptyTab(index: number, overrides?: Partial<WorkbenchTab>): WorkbenchTab {
  return {
    id: `tab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: overrides?.title ?? `请求 #${index}`,
    rawHttp: overrides?.rawHttp ?? SAMPLE_RAW_REQUEST,
    host: overrides?.host ?? "example.com",
    port: overrides?.port ?? 443,
    useHttps: overrides?.useHttps ?? true,
    autoFixContentLength: true,
    followRedirects: false,
    timeoutMs: 15000,
    proxyOverride: null,
    concurrency: 20,
    fuzzMode: "clusterBomb",
    payloadSpecs: [
      {
        kind: "list",
        items: ["admin", "test", "guest", "root"],
        start: 1,
        end: 100,
        step: 1,
        padWidth: 0,
        filePath: null,
      },
    ],
    sending: false,
    lastResponse: null,
    fuzzTaskId: null,
    fuzzRunning: false,
    fuzzCompleted: 0,
    fuzzTotal: 0,
    fuzzResults: [],
    selectedFuzzIndex: null,
    ...overrides,
  };
}

export default function App() {
  const [activePage, setActivePage] = useState<NavPage>("proxy");
  const [lastWorkPage, setLastWorkPage] = useState<"proxy" | "workbench">("proxy");
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [keepChromeSession, setKeepChromeSession] = useState(false);
  const [status, setStatus] = useState<ProxyStatus>({
    running: false,
    listenHost: "127.0.0.1",
    listenPort: 8083,
    interceptMode: "pass",
    pendingIntercepts: 0,
    totalRecords: 0,
    detectedChromePath: null,
    mcpRunning: false,
    mcpBindHost: "127.0.0.1",
    mcpPort: 18083,
    mcpAuthRequired: false,
    mcpAllowSend: false,
  });
  const [lanIps, setLanIps] = useState<string[]>([]);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpModalPendingApply, setMcpModalPendingApply] = useState(false);
  const [records, setRecords] = useState<HttpRecordSummary[]>([]);
  const [intercepts, setIntercepts] = useState<InterceptItem[]>([]);
  const [tabs, setTabs] = useState<WorkbenchTab[]>(() => [createEmptyTab(1)]);
  const [activeTabId, setActiveTabId] = useState<string>(() => "");
  const [workbenchUnread, setWorkbenchUnread] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: "info" | "error" } | null>(null);

  useEffect(() => {
    if (!activeTabId && tabs.length > 0) {
      setActiveTabId(tabs[0].id);
    }
  }, [activeTabId, tabs]);

  useEffect(() => {
    if (config) {
      setKeepChromeSession(config.chromeKeepSession);
    }
  }, [config?.chromeKeepSession]);

  const showToast = useCallback((msg: string, tone: "info" | "error" = "info") => {
    setToast({ msg, tone });
    setTimeout(() => {
      setToast((cur) => (cur?.msg === msg ? null : cur));
    }, 3000);
  }, []);

  const refreshLanIps = useCallback(async () => {
    try {
      const ips = await api.getLanIps();
      setLanIps(ips);
    } catch {
      // Non-fatal
    }
  }, []);

  // Apply light/dark/system theme class on <html>
  useEffect(() => {
    const theme = config?.theme ?? "system";
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");

    const apply = () => {
      const dark = theme === "dark" || (theme === "system" && mq.matches);
      root.classList.toggle("dark", dark);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [config?.theme]);

  // Initial load + Tauri real-time event listeners
  useEffect(() => {
    let mounted = true;
    Promise.all([
      api.getConfig(),
      api.getProxyStatus(),
      api.listTraffic(),
      api.listPendingIntercepts(),
    ])
      .then(([cfg, st, list, pending]) => {
        if (!mounted) return;
        setConfig(cfg);
        setStatus(st);
        setRecords(list);
        setIntercepts(pending);
        void refreshLanIps();
      })
      .catch((e) => {
        if (mounted) showToast(`初始化失败: ${String(e)}`, "error");
      });

    const unsubs: Array<Promise<() => void>> = [];

    unsubs.push(
      api.onTrafficNew((item) => {
        setRecords((prev) => {
          const cap = 5000;
          const next = prev.length >= cap ? [...prev.slice(prev.length - cap + 1), item] : [...prev, item];
          return next;
        });
      })
    );

    unsubs.push(
      api.onInterceptAdded((item) => {
        setIntercepts((prev) => {
          const exists = prev.some((x) => x.id === item.id);
          return exists ? prev.map((x) => (x.id === item.id ? item : x)) : [...prev, item];
        });
      })
    );

    unsubs.push(
      api.onInterceptResolved((id) => {
        setIntercepts((prev) => prev.filter((x) => x.id !== id));
      })
    );

    unsubs.push(
      api.onInterceptModeChanged((mode) => {
        setStatus((prev) => ({ ...prev, interceptMode: mode }));
      })
    );

    unsubs.push(
      api.onFuzzResult((item) => {
        setTabs((prev) =>
          prev.map((t) =>
            t.fuzzTaskId === item.taskId
              ? { ...t, fuzzResults: [...t.fuzzResults, item] }
              : t
          )
        );
      })
    );

    unsubs.push(
      api.onFuzzProgress((ev) => {
        setTabs((prev) =>
          prev.map((t) =>
            t.fuzzTaskId === ev.taskId
              ? {
                  ...t,
                  fuzzCompleted: ev.completed,
                  fuzzTotal: ev.total,
                  fuzzRunning: !ev.done,
                }
              : t
          )
        );
      })
    );

    unsubs.push(
      api.onWorkbenchPush((payload) => {
        const tab = createEmptyTab(Date.now() % 1000, {
          title: payload.title,
          note: payload.note ?? null,
          rawHttp: payload.rawHttp,
          host: payload.host,
          port: payload.port,
          useHttps: payload.useHttps,
        });
        setTabs((prev) => [...prev, tab]);
        setActiveTabId(tab.id);
        setWorkbenchUnread(true);
        showToast(
          payload.note
            ? `AI 推送到工作台「${payload.title}」：${payload.note}`
            : `AI 已将待测请求「${payload.title}」推送到工作台`
        );
      })
    );

    return () => {
      mounted = false;
      unsubs.forEach((p) => p.then((fn) => fn()).catch(() => {}));
    };
  }, [refreshLanIps, showToast]);

  const handleToggleProxy = async () => {
    try {
      const next = status.running ? await api.stopProxy() : await api.startProxy();
      setStatus(next);
      showToast(
        next.running
          ? `代理已启动：${next.listenHost}:${next.listenPort}`
          : "代理监听已停止"
      );
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleLaunchChrome = async (keepSession: boolean) => {
    try {
      const next = await api.launchChrome(keepSession);
      setStatus(next);
      showToast(`已启动免配置隔离 Chrome（代理 ${next.listenHost}:${next.listenPort}）`);
    } catch (e) {
      showToast(String(e), "error");
    }
  };

  const handleSetInterceptMode = async (mode: InterceptMode) => {
    const applied = await api.setInterceptMode(mode);
    setStatus((prev) => ({ ...prev, interceptMode: applied }));
  };

  const handleClearRecords = async () => {
    await api.clearTraffic();
    setRecords([]);
  };

  const handleSaveConfig = async (nextCfg: AppConfig, restartIfRunning = false) => {
    const saved = await api.saveConfig(nextCfg);
    setConfig(saved);
    if (restartIfRunning && status.running) {
      const st = await api.restartProxy();
      setStatus(st);
    } else {
      const st = await api.getProxyStatus();
      setStatus(st);
    }
    return saved;
  };

  const handleUpdateMcp = async (
    enabled: boolean,
    bindHost: string,
    port: number,
    authToken: string,
    allowSend: boolean
  ) => {
    const [savedCfg, st] = await api.setMcpSettings(
      enabled,
      bindHost,
      port,
      authToken,
      allowSend
    );
    setConfig(savedCfg);
    setStatus(st);
    if (enabled) {
      showToast(
        st.mcpAuthRequired
          ? `MCP 已监听 ${st.mcpBindHost}:${st.mcpPort}（局域网 Token 鉴权已启用${allowSend ? " · 允许 AI 发包" : " · 只读协作"}）`
          : `MCP 服务已启动：http://${st.mcpBindHost}:${st.mcpPort}/mcp${allowSend ? "（允许 AI 发包）" : "（只读协作模式）"}`
      );
    } else {
      showToast("内置 MCP 服务已停止");
    }
    return savedCfg;
  };

  const handleToggleMcpQuick = async () => {
    if (!config) return;
    try {
      await handleUpdateMcp(
        !status.mcpRunning,
        config.mcpBindHost,
        config.mcpPort,
        config.mcpAuthToken,
        config.mcpAllowSend
      );
    } catch (e) {
      showToast(`MCP 切换失败: ${String(e)}`, "error");
    }
  };

  const handleToggleAllowSendQuick = async () => {
    if (!config) return;
    const nextAllow = !config.mcpAllowSend;
    try {
      const [savedCfg, st] = await api.setMcpSettings(
        status.mcpRunning,
        config.mcpBindHost,
        config.mcpPort,
        config.mcpAuthToken,
        nextAllow
      );
      setConfig(savedCfg);
      setStatus(st);
      showToast(
        nextAllow
          ? "已开启「允许 AI 发包」（AI 发包须填写目的并实时记入历史流量）"
          : "已切换为「只读模式」（AI 仅可读取流量与推送到工作台）"
      );
    } catch (e) {
      showToast(`切换 AI 权限失败: ${String(e)}`, "error");
    }
  };

  const handleSelectPage = (page: NavPage) => {
    setActivePage(page);
    if (page !== "settings") {
      setLastWorkPage(page);
    }
    if (page === "workbench") setWorkbenchUnread(false);
    if (page === "settings") void refreshLanIps();
  };

  const handleToggleSettings = () => {
    if (activePage === "settings") {
      setActivePage(lastWorkPage);
    } else {
      void refreshLanIps();
      setActivePage("settings");
    }
  };

  const openMcpConfigModal = (pendingApply = false) => {
    void refreshLanIps();
    setMcpModalPendingApply(pendingApply);
    setMcpModalOpen(true);
  };

  const handleCycleTheme = async () => {
    if (!config) return;
    const order: ThemeMode[] = ["light", "dark", "system"];
    const nextTheme = order[(order.indexOf(config.theme) + 1) % order.length];
    const saved = await api.saveConfig({ ...config, theme: nextTheme });
    setConfig(saved);
  };

  const handleSaveCaptureFilter = async (nextFilter: CaptureFilterConfig) => {
    const saved = await api.updateCaptureFilter(nextFilter);
    setConfig(saved);
    showToast("采集过滤器已更新");
  };

  const handleSaveInterceptRule = async (nextRule: InterceptRuleConfig) => {
    const saved = await api.updateInterceptRule(nextRule);
    setConfig(saved);
    showToast("条件劫持规则已保存");
  };

  const handleUpdateTab = useCallback(
    (id: string, updater: (t: WorkbenchTab) => WorkbenchTab) => {
      setTabs((prev) => prev.map((t) => (t.id === id ? updater(t) : t)));
    },
    []
  );

  const handleNewTab = useCallback(
    (initial?: Partial<WorkbenchTab>) => {
      const tab = createEmptyTab(tabs.length + 1, initial);
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(tab.id);
    },
    [tabs.length]
  );

  const handleCloseTab = useCallback(
    (id: string) => {
      setTabs((prev) => {
        if (prev.length <= 1) return prev;
        const idx = prev.findIndex((t) => t.id === id);
        const next = prev.filter((t) => t.id !== id);
        if (activeTabId === id) {
          setActiveTabId(next[Math.max(0, idx - 1)].id);
        }
        return next;
      });
    },
    [activeTabId]
  );

  const handleSendToWorkbench = useCallback(
    (payload: {
      rawHttp: string;
      host: string;
      port: number;
      useHttps: boolean;
      title: string;
      note?: string | null;
    }) => {
      const tab = createEmptyTab(tabs.length + 1, {
        title: payload.title,
        note: payload.note ?? null,
        rawHttp: payload.rawHttp,
        host: payload.host,
        port: payload.port,
        useHttps: payload.useHttps,
      });
      setTabs((prev) => [...prev, tab]);
      setActiveTabId(tab.id);
      setLastWorkPage("workbench");
      setActivePage("workbench");
      setWorkbenchUnread(false);
    },
    [tabs.length]
  );

  const handleSendSingle = useCallback(
    async (tabId: string) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const inferred = extractTargetFromRawHttp(tab.rawHttp, tab.useHttps);
      const targetHost = tab.host.trim() || inferred.host;
      const targetPort = tab.host.trim() ? tab.port : inferred.port;

      if (!targetHost) {
        showToast("无法识别目标 Host，请在顶部输入框填写目标主机", "error");
        return;
      }

      handleUpdateTab(tabId, (t) => ({
        ...t,
        host: targetHost,
        port: targetPort,
        sending: true,
        fuzzResults: [],
        selectedFuzzIndex: null,
      }));

      try {
        const res = await api.workbenchSend({
          rawHttp: tab.rawHttp,
          host: targetHost,
          port: targetPort,
          useHttps: tab.useHttps,
          autoFixContentLength: tab.autoFixContentLength,
          followRedirects: tab.followRedirects,
          timeoutMs: tab.timeoutMs,
          proxyOverride: tab.proxyOverride,
        });
        handleUpdateTab(tabId, (t) => ({
          ...t,
          sending: false,
          lastResponse: res,
        }));
      } catch (e) {
        handleUpdateTab(tabId, (t) => ({ ...t, sending: false }));
        showToast(`发送失败: ${String(e)}`, "error");
      }
    },
    [tabs, handleUpdateTab, showToast]
  );

  const handleStartFuzz = useCallback(
    async (tabId: string) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (!tab) return;
      const inferred = extractTargetFromRawHttp(tab.rawHttp, tab.useHttps);
      const targetHost = tab.host.trim() || inferred.host;
      const targetPort = tab.host.trim() ? tab.port : inferred.port;

      if (!targetHost) {
        showToast("请先填写目标主机 Host", "error");
        return;
      }

      const taskId = `fuzz-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      handleUpdateTab(tabId, (t) => ({
        ...t,
        host: targetHost,
        port: targetPort,
        fuzzTaskId: taskId,
        fuzzRunning: true,
        fuzzCompleted: 0,
        fuzzTotal: 0,
        fuzzResults: [],
        selectedFuzzIndex: null,
      }));

      try {
        const total = await api.workbenchStartFuzz({
          taskId,
          rawTemplate: tab.rawHttp,
          host: targetHost,
          port: targetPort,
          useHttps: tab.useHttps,
          mode: tab.fuzzMode,
          payloads: tab.payloadSpecs,
          concurrency: tab.concurrency,
          timeoutMs: tab.timeoutMs,
          autoFixContentLength: tab.autoFixContentLength,
          followRedirects: tab.followRedirects,
          proxyOverride: tab.proxyOverride,
        });
        handleUpdateTab(tabId, (t) => ({ ...t, fuzzTotal: total }));
      } catch (e) {
        handleUpdateTab(tabId, (t) => ({ ...t, fuzzRunning: false }));
        showToast(String(e), "error");
      }
    },
    [tabs, handleUpdateTab, showToast]
  );

  const handleCancelFuzz = useCallback(
    async (tabId: string) => {
      const tab = tabs.find((t) => t.id === tabId);
      if (tab?.fuzzTaskId) {
        await api.workbenchCancelFuzz(tab.fuzzTaskId);
      }
    },
    [tabs]
  );

  if (!config) {
    return (
      <div
        className="h-full flex items-center justify-center text-xs"
        style={{ color: "var(--text-muted)" }}
      >
        正在初始化 Relay...
      </div>
    );
  }

  return (
    <div className="h-full w-full flex flex-col overflow-hidden">
      <TopBar
        activePage={activePage}
        status={status}
        keepChromeSession={keepChromeSession}
        pendingIntercepts={intercepts.length}
        workbenchUnread={workbenchUnread}
        theme={config.theme}
        onSelectPage={handleSelectPage}
        onToggleSettings={handleToggleSettings}
        onToggleProxy={handleToggleProxy}
        onLaunchChrome={() => handleLaunchChrome(keepChromeSession)}
        onToggleKeepChromeSession={() => setKeepChromeSession((v) => !v)}
        onToggleMcp={handleToggleMcpQuick}
        onOpenMcpConfig={() => openMcpConfigModal(false)}
        onToggleAllowSend={handleToggleAllowSendQuick}
        onCycleTheme={handleCycleTheme}
      />

      <main className="flex-1 min-h-0 w-full overflow-hidden relative">
        <div className={activePage === "proxy" ? "h-full" : "hidden"}>
          <ProxyView
            config={config}
            status={status}
            records={records}
            intercepts={intercepts}
            onSetInterceptMode={handleSetInterceptMode}
            onClearRecords={handleClearRecords}
            onSaveCaptureFilter={handleSaveCaptureFilter}
            onSaveInterceptRule={handleSaveInterceptRule}
            onSendToWorkbench={handleSendToWorkbench}
            onToast={showToast}
          />
        </div>

        <div className={activePage === "workbench" ? "h-full" : "hidden"}>
          <WorkbenchView
            tabs={tabs}
            activeTabId={activeTabId}
            onSelectTab={setActiveTabId}
            onNewTab={handleNewTab}
            onCloseTab={handleCloseTab}
            onUpdateTab={handleUpdateTab}
            onSendSingle={handleSendSingle}
            onStartFuzz={handleStartFuzz}
            onCancelFuzz={handleCancelFuzz}
          />
        </div>

        {activePage === "settings" && (
          <SettingsView
            config={config}
            status={status}
            lanIps={lanIps}
            onRefreshLanIps={refreshLanIps}
            onOpenMcpConfig={(pending) => openMcpConfigModal(Boolean(pending))}
            onSaveConfig={handleSaveConfig}
            onUpdateMcp={handleUpdateMcp}
            onToast={showToast}
          />
        )}

        <McpConfigModal
          open={mcpModalOpen}
          bindHost={status.mcpBindHost}
          port={status.mcpPort}
          running={status.mcpRunning}
          authRequired={status.mcpAuthRequired}
          authToken={config.mcpAuthToken}
          lanIps={lanIps}
          configPendingApply={mcpModalPendingApply}
          showGoToSettings={activePage !== "settings"}
          onGoToSettings={() => {
            void refreshLanIps();
            setActivePage("settings");
          }}
          onClose={() => setMcpModalOpen(false)}
        />

        {/* Minimal floating toast */}
        {toast && (
          <div
            className="fixed bottom-4 right-5 z-50 px-3.5 py-2 rounded-lg border shadow-lg text-xs font-medium backdrop-blur-md"
            style={{
              backgroundColor:
                toast.tone === "error" ? "rgba(239, 68, 68, 0.95)" : "var(--bg-surface)",
              borderColor:
                toast.tone === "error" ? "rgba(239, 68, 68, 0.6)" : "var(--border-strong)",
              color: toast.tone === "error" ? "#ffffff" : "var(--text-primary)",
            }}
          >
            {toast.msg}
          </div>
        )}
      </main>
    </div>
  );
}
