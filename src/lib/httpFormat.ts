export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function splitRawHttp(raw: string): { header: string; body: string; sep: string } {
  const crlfIdx = raw.indexOf("\r\n\r\n");
  if (crlfIdx !== -1) {
    return {
      header: raw.slice(0, crlfIdx),
      body: raw.slice(crlfIdx + 4),
      sep: "\r\n\r\n",
    };
  }
  const lfIdx = raw.indexOf("\n\n");
  if (lfIdx !== -1) {
    return {
      header: raw.slice(0, lfIdx),
      body: raw.slice(lfIdx + 2),
      sep: "\n\n",
    };
  }
  return { header: raw, body: "", sep: "\r\n\r\n" };
}

export function tryBeautifyHttp(raw: string): string {
  const { header, body, sep } = splitRawHttp(raw);
  const trimmed = body.trim();
  if (!trimmed) return raw;
  try {
    const parsed = JSON.parse(trimmed);
    return `${header}${sep}${JSON.stringify(parsed, null, 2)}`;
  } catch {
    // Also try formatting URL-encoded form body or leave untouched
    return raw;
  }
}

export function extractTargetFromRawHttp(
  raw: string,
  fallbackHttps = true
): { host: string; port: number; useHttps: boolean } {
  const lines = raw.split(/\r?\n/);
  let hostHeader = "";
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) break;
    const colon = line.indexOf(":");
    if (colon !== -1) {
      const k = line.slice(0, colon).trim().toLowerCase();
      if (k === "host") {
        hostHeader = line.slice(colon + 1).trim();
        break;
      }
    }
  }
  if (!hostHeader) {
    return { host: "", port: fallbackHttps ? 443 : 80, useHttps: fallbackHttps };
  }
  if (hostHeader.startsWith("[")) {
    const end = hostHeader.indexOf("]");
    if (end !== -1) {
      const ip = hostHeader.slice(0, end + 1);
      const rest = hostHeader.slice(end + 1);
      const port = rest.startsWith(":")
        ? parseInt(rest.slice(1), 10) || (fallbackHttps ? 443 : 80)
        : fallbackHttps
          ? 443
          : 80;
      return { host: ip, port, useHttps: fallbackHttps };
    }
  }
  const colonIdx = hostHeader.lastIndexOf(":");
  if (colonIdx !== -1) {
    const h = hostHeader.slice(0, colonIdx);
    const p = parseInt(hostHeader.slice(colonIdx + 1), 10);
    if (!Number.isNaN(p)) {
      return { host: h, port: p, useHttps: p === 443 ? true : p === 80 ? false : fallbackHttps };
    }
  }
  return { host: hostHeader, port: fallbackHttps ? 443 : 80, useHttps: fallbackHttps };
}

export function buildCurlCommand(raw: string, scheme: string, host: string, port: number): string {
  const { header, body } = splitRawHttp(raw);
  const lines = header.split(/\r?\n/);
  const first = (lines[0] || "GET / HTTP/1.1").trim().split(/\s+/);
  const method = first[0] || "GET";
  const path = first[1] || "/";

  const defaultPort = scheme === "https" ? 443 : 80;
  const url =
    path.startsWith("http://") || path.startsWith("https://")
      ? path
      : `${scheme}://${host}${port !== defaultPort ? `:${port}` : ""}${path}`;

  const esc = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const parts = [`curl -i -k -X ${method} ${esc(url)}`];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const k = line.slice(0, colon).trim();
    const v = line.slice(colon + 1).trim();
    const lower = k.toLowerCase();
    if (lower === "host" || lower === "content-length") continue;
    parts.push(`-H ${esc(`${k}: ${v}`)}`);
  }

  if (body.length > 0) {
    parts.push(`--data-raw ${esc(body)}`);
  }
  return parts.join(" \\\n  ");
}

export function countFuzzMarkers(raw: string): number {
  const matches = raw.match(/§[^§]*§/g);
  return matches ? matches.length : 0;
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  try {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      arr[i] = bin.charCodeAt(i);
    }
    return arr;
  } catch {
    return new Uint8Array(0);
  }
}

export function textToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Quick inline decoders for security testing selection popover */
export interface QuickDecodeResult {
  label: string;
  value: string;
}

export function inspectSelectedText(text: string): QuickDecodeResult[] {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 4000) return [];
  const results: QuickDecodeResult[] = [];

  // URL decode
  if (trimmed.includes("%") || trimmed.includes("+")) {
    try {
      const dec = decodeURIComponent(trimmed.replace(/\+/g, " "));
      if (dec !== trimmed) {
        results.push({ label: "URL 解码", value: dec });
      }
    } catch {
      // ignore
    }
  }

  // URL encode
  try {
    const enc = encodeURIComponent(trimmed);
    if (enc !== trimmed && results.length === 0) {
      results.push({ label: "URL 编码", value: enc });
    }
  } catch {
    // ignore
  }

  // JWT decode
  const jwtParts = trimmed.split(".");
  if (jwtParts.length === 3 && jwtParts[0].length > 4 && jwtParts[1].length > 4) {
    try {
      const b64Url = (s: string) => {
        const pad = s.replace(/-/g, "+").replace(/_/g, "/");
        return atob(pad + "=".repeat((4 - (pad.length % 4)) % 4));
      };
      const hdr = JSON.parse(b64Url(jwtParts[0]));
      const pay = JSON.parse(b64Url(jwtParts[1]));
      results.push({
        label: "JWT 解析",
        value: `${JSON.stringify(hdr)}\n${JSON.stringify(pay, null, 2)}`,
      });
    } catch {
      // not a JWT
    }
  }

  // Base64 decode
  if (/^[A-Za-z0-9+/=_-]{4,}$/.test(trimmed) && jwtParts.length !== 3) {
    try {
      const norm = trimmed.replace(/-/g, "+").replace(/_/g, "/");
      const padded = norm + "=".repeat((4 - (norm.length % 4)) % 4);
      const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (/^[\x20-\x7e\r\n\t\u4e00-\u9fff]+$/.test(decoded) && decoded !== trimmed) {
        results.push({ label: "Base64 解码", value: decoded });
      }
    } catch {
      // ignore
    }
  }

  // Base64 encode
  try {
    const bytes = new TextEncoder().encode(trimmed);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    results.push({ label: "Base64 编码", value: btoa(bin) });
  } catch {
    // ignore
  }

  // Unicode \uXXXX decode
  if (/\\u[0-9a-fA-F]{4}/.test(trimmed)) {
    try {
      const decoded = trimmed.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
        String.fromCharCode(parseInt(h, 16))
      );
      results.push({ label: "Unicode 解码", value: decoded });
    } catch {
      // ignore
    }
  }

  return results.slice(0, 4);
}
