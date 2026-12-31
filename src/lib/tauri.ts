import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AppConfig,
  CaptureFilterConfig,
  FuzzProgressEvent,
  FuzzResultItem,
  FuzzRunRequest,
  HttpRecordDetail,
  HttpRecordSummary,
  InterceptDecisionPayload,
  InterceptItem,
  InterceptMode,
  InterceptRuleConfig,
  ProxyStatus,
  ProxyTestResult,
  TrafficSearchHit,
  WorkbenchPushPayload,
  WorkbenchResponse,
  WorkbenchSendRequest,
} from "../types";

export const api = {
  getConfig: () => invoke<AppConfig>("get_config"),
  getLanIps: () => invoke<string[]>("get_lan_ips"),
  generateMcpToken: () => invoke<string>("generate_mcp_token"),
  saveConfig: (config: AppConfig) => invoke<AppConfig>("save_app_config", { config }),
  updateCaptureFilter: (captureFilter: CaptureFilterConfig) =>
    invoke<AppConfig>("update_capture_filter", { captureFilter }),
  updateInterceptRule: (interceptRule: InterceptRuleConfig) =>
    invoke<AppConfig>("update_intercept_rule", { interceptRule }),

  getProxyStatus: () => invoke<ProxyStatus>("get_proxy_status"),
  setMcpSettings: (
    enabled: boolean,
    bindHost: string,
    port: number,
    authToken: string,
    allowSend: boolean
  ) =>
    invoke<[AppConfig, ProxyStatus]>("set_mcp_settings", {
      enabled,
      bindHost,
      port,
      authToken,
      allowSend,
    }),
  startProxy: () => invoke<ProxyStatus>("start_proxy"),
  stopProxy: () => invoke<ProxyStatus>("stop_proxy"),
  restartProxy: () => invoke<ProxyStatus>("restart_proxy"),

  launchChrome: (keepSession?: boolean) =>
    invoke<ProxyStatus>("launch_chrome", { keepSession: keepSession ?? null }),
  clearChromeSession: () => invoke<void>("clear_chrome_session"),

  setInterceptMode: (mode: InterceptMode) =>
    invoke<InterceptMode>("set_intercept_mode", { mode }),
  listPendingIntercepts: () => invoke<InterceptItem[]>("list_pending_intercepts"),
  resolveIntercept: (payload: InterceptDecisionPayload) =>
    invoke<boolean>("resolve_intercept", { payload }),
  forwardAllIntercepts: () => invoke<void>("forward_all_intercepts"),
  dropAllIntercepts: () => invoke<void>("drop_all_intercepts"),

  listTraffic: () => invoke<HttpRecordSummary[]>("list_traffic"),
  getTrafficDetail: (id: number) => invoke<HttpRecordDetail | null>("get_traffic_detail", { id }),
  clearTraffic: () => invoke<void>("clear_traffic"),
  searchTraffic: (query: string, includeBody: boolean) =>
    invoke<TrafficSearchHit[]>("search_traffic", { query, includeBody }),

  testProxyConnectivity: (proxyUrl: string) =>
    invoke<ProxyTestResult>("test_proxy_connectivity", { proxyUrl }),
  exportCaCert: (targetPath: string) => invoke<string>("export_ca_cert", { targetPath }),
  getCaCertPem: () => invoke<string>("get_ca_cert_pem"),

  workbenchSend: (req: WorkbenchSendRequest) =>
    invoke<WorkbenchResponse>("workbench_send", { req }),
  workbenchStartFuzz: (req: FuzzRunRequest) => invoke<number>("workbench_start_fuzz", { req }),
  workbenchCancelFuzz: (taskId: string) =>
    invoke<void>("workbench_cancel_fuzz", { taskId }),

  onTrafficNew: (cb: (item: HttpRecordSummary) => void): Promise<UnlistenFn> =>
    listen<HttpRecordSummary>("relay://traffic-new", (e) => cb(e.payload)),
  onInterceptAdded: (cb: (item: InterceptItem) => void): Promise<UnlistenFn> =>
    listen<InterceptItem>("relay://intercept-added", (e) => cb(e.payload)),
  onInterceptResolved: (cb: (id: number) => void): Promise<UnlistenFn> =>
    listen<number>("relay://intercept-resolved", (e) => cb(e.payload)),
  onInterceptModeChanged: (cb: (mode: InterceptMode) => void): Promise<UnlistenFn> =>
    listen<InterceptMode>("relay://intercept-mode-changed", (e) => cb(e.payload)),
  onFuzzResult: (cb: (item: FuzzResultItem) => void): Promise<UnlistenFn> =>
    listen<FuzzResultItem>("relay://fuzz-result", (e) => cb(e.payload)),
  onFuzzProgress: (cb: (ev: FuzzProgressEvent) => void): Promise<UnlistenFn> =>
    listen<FuzzProgressEvent>("relay://fuzz-progress", (e) => cb(e.payload)),
  onWorkbenchPush: (cb: (payload: WorkbenchPushPayload) => void): Promise<UnlistenFn> =>
    listen<WorkbenchPushPayload>("relay://workbench-push", (e) => cb(e.payload)),
};
