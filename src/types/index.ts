export type ThemeMode = "system" | "light" | "dark";
export type InterceptMode = "pass" | "conditional" | "manual";
export type ConditionalBehavior = "matchOnly" | "switchToManual";
export type NavPage = "proxy" | "workbench" | "settings";

export interface CaptureFilterConfig {
  enabled: boolean;
  blockBrowserNoise: boolean;
  blockStaticJs: boolean;
  includeHosts: string[];
  excludeHosts: string[];
  includePaths: string[];
  excludePaths: string[];
  includeExtensions: string[];
  excludeExtensions: string[];
  excludeContentTypes: string[];
  excludeMethods: string[];
}

export interface InterceptRuleConfig {
  behavior: ConditionalBehavior;
  includeHosts: string[];
  excludeHosts: string[];
  includePaths: string[];
  excludePaths: string[];
  includeExtensions: string[];
  excludeExtensions: string[];
  excludeContentTypes: string[];
  excludeMethods: string[];
}

export interface AppConfig {
  listenHost: string;
  listenPort: number;
  upstreamProxy: string;
  upstreamEnabled: boolean;
  http2Enabled: boolean;
  chromePath: string;
  chromeKeepSession: boolean;
  maxHistory: number;
  theme: ThemeMode;
  captureFilter: CaptureFilterConfig;
  interceptRule: InterceptRuleConfig;
  mcpEnabled: boolean;
  mcpBindHost: string;
  mcpPort: number;
  mcpAuthToken: string;
  mcpAllowSend: boolean;
}

export interface ProxyStatus {
  running: boolean;
  listenHost: string;
  listenPort: number;
  interceptMode: InterceptMode;
  pendingIntercepts: number;
  totalRecords: number;
  detectedChromePath: string | null;
  mcpRunning: boolean;
  mcpBindHost: string;
  mcpPort: number;
  mcpAuthRequired: boolean;
  mcpAllowSend: boolean;
}

export interface HttpRecordSummary {
  id: number;
  timestamp: string;
  method: string;
  scheme: string;
  host: string;
  port: number;
  path: string;
  url: string;
  status: number | null;
  contentType: string;
  reqSize: number;
  resSize: number;
  durationMs: number;
  intercepted: boolean;
  source: "proxy" | "mcp" | string;
  purpose?: string | null;
  error: string | null;
}

export interface TrafficSearchHit {
  id: number;
  matchedIn: string;
  snippet: string;
}

export interface WorkbenchPushPayload {
  title: string;
  rawHttp: string;
  host: string;
  port: number;
  useHttps: boolean;
  note: string | null;
}

export interface HttpRecordDetail {
  summary: HttpRecordSummary;
  requestRaw: string;
  requestRawB64: string;
  responseRaw: string;
  responseRawB64: string;
  responseBodyText: string;
}

export type InterceptPhase = "request" | "response";

export interface InterceptItem {
  id: number;
  order: number;
  phase: InterceptPhase;
  method: string;
  scheme: string;
  host: string;
  port: number;
  url: string;
  rawText: string;
  rawB64: string;
}

export interface InterceptDecisionPayload {
  id: number;
  action: "forward" | "interceptResponse" | "drop";
  modifiedRaw: string | null;
}

export interface ViewFilterState {
  mode: "hide" | "onlyShow";
  host: string;
  path: string;
  extensions: string;
  contentType: string;
  keyword: string;
  statusCodes: string;
}

export interface WorkbenchSendRequest {
  rawHttp: string;
  host: string;
  port: number;
  useHttps: boolean;
  autoFixContentLength: boolean;
  followRedirects: boolean;
  timeoutMs: number;
  proxyOverride: string | null;
}

export interface WorkbenchResponse {
  status: number;
  statusText: string;
  durationMs: number;
  resSize: number;
  contentType: string;
  rawText: string;
  rawB64: string;
  bodyText: string;
  error: string | null;
}

export interface FuzzPayloadSpec {
  kind: "list" | "numbers" | "file";
  items: string[];
  start: number;
  end: number;
  step: number;
  padWidth: number;
  filePath: string | null;
}

export interface FuzzRunRequest {
  taskId: string;
  rawTemplate: string;
  host: string;
  port: number;
  useHttps: boolean;
  mode: "clusterBomb" | "pitchfork";
  payloads: FuzzPayloadSpec[];
  concurrency: number;
  timeoutMs: number;
  autoFixContentLength: boolean;
  followRedirects: boolean;
  proxyOverride: string | null;
}

export interface FuzzResultItem {
  taskId: string;
  index: number;
  payloads: string[];
  status: number;
  resSize: number;
  durationMs: number;
  contentType: string;
  requestRaw: string;
  responseRaw: string;
  responseBodyText: string;
  error: string | null;
}

export interface FuzzProgressEvent {
  taskId: string;
  completed: number;
  total: number;
  done: boolean;
  cancelled: boolean;
}

export interface ProxyTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
}

export interface WorkbenchTab {
  id: string;
  title: string;
  note?: string | null;
  rawHttp: string;
  host: string;
  port: number;
  useHttps: boolean;
  autoFixContentLength: boolean;
  followRedirects: boolean;
  timeoutMs: number;
  proxyOverride: string | null;
  concurrency: number;
  fuzzMode: "clusterBomb" | "pitchfork";
  payloadSpecs: FuzzPayloadSpec[];
  // Runtime output
  sending: boolean;
  lastResponse: WorkbenchResponse | null;
  fuzzTaskId: string | null;
  fuzzRunning: boolean;
  fuzzCompleted: number;
  fuzzTotal: number;
  fuzzResults: FuzzResultItem[];
  selectedFuzzIndex: number | null;
}
