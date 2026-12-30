import type { HttpRecordSummary, ViewFilterState } from "../types";

export const DEFAULT_VIEW_FILTER: ViewFilterState = {
  mode: "hide",
  host: "",
  path: "",
  extensions: "",
  contentType: "",
  keyword: "",
  statusCodes: "",
};

function parseCsv(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function wildcardMatch(text: string, pattern: string): boolean {
  const t = text.toLowerCase();
  const p = pattern.toLowerCase();
  if (!p.includes("*")) {
    return t.includes(p);
  }
  const escaped = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  try {
    return new RegExp(`^${escaped}$`, "i").test(t);
  } catch {
    return t.includes(p);
  }
}

function matchesStatusExpression(status: number | null, expr: string): boolean {
  if (status === null) return false;
  const tokens = parseCsv(expr);
  for (const tok of tokens) {
    if (tok.includes("-")) {
      const [a, b] = tok.split("-").map((n) => parseInt(n.trim(), 10));
      if (!Number.isNaN(a) && !Number.isNaN(b) && status >= a && status <= b) {
        return true;
      }
    } else if (tok.endsWith("xx") && tok.length === 3) {
      const prefix = parseInt(tok[0], 10);
      if (!Number.isNaN(prefix) && Math.floor(status / 100) === prefix) {
        return true;
      }
    } else {
      const num = parseInt(tok, 10);
      if (!Number.isNaN(num) && status === num) {
        return true;
      }
    }
  }
  return false;
}

export function isViewFilterActive(f: ViewFilterState): boolean {
  return Boolean(
    f.host.trim() ||
      f.path.trim() ||
      f.extensions.trim() ||
      f.contentType.trim() ||
      f.keyword.trim() ||
      f.statusCodes.trim()
  );
}

export function matchesViewFilter(
  rec: HttpRecordSummary,
  quickSearch: string,
  f: ViewFilterState
): boolean {
  // Always apply top quick search bar first
  const q = quickSearch.trim().toLowerCase();
  if (q) {
    const hay = `${rec.method} ${rec.host} ${rec.path} ${rec.status ?? ""} ${rec.contentType} ${rec.purpose ?? ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }

  if (!isViewFilterActive(f)) {
    return true;
  }

  const cleanPath = rec.path.split("?")[0].toLowerCase();
  const checks: boolean[] = [];

  if (f.host.trim()) {
    const hosts = parseCsv(f.host);
    checks.push(hosts.some((p) => wildcardMatch(rec.host, p)));
  }
  if (f.path.trim()) {
    const paths = parseCsv(f.path);
    checks.push(paths.some((p) => wildcardMatch(rec.path, p)));
  }
  if (f.extensions.trim()) {
    const exts = parseCsv(f.extensions).map((e) => (e.startsWith(".") ? e : `.${e}`));
    checks.push(exts.some((ext) => cleanPath.endsWith(ext)));
  }
  if (f.contentType.trim()) {
    const cts = parseCsv(f.contentType);
    checks.push(cts.some((ct) => wildcardMatch(rec.contentType, ct)));
  }
  if (f.keyword.trim()) {
    const kws = parseCsv(f.keyword);
    const hay = `${rec.method} ${rec.url} ${rec.contentType} ${rec.purpose ?? ""} ${rec.error ?? ""}`.toLowerCase();
    checks.push(kws.some((kw) => hay.includes(kw)));
  }
  if (f.statusCodes.trim()) {
    checks.push(matchesStatusExpression(rec.status, f.statusCodes));
  }

  if (f.mode === "onlyShow") {
    // Must satisfy all filled criteria
    return checks.every(Boolean);
  } else {
    // Hide mode: if any filled criterion matches, hide it
    return !checks.some(Boolean);
  }
}
