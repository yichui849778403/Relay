import React, { useMemo } from "react";
import { decodeBase64ToBytes, textToBytes } from "../lib/httpFormat";

interface HexViewerProps {
  base64?: string;
  fallbackText?: string;
}

export const HexViewer: React.FC<HexViewerProps> = ({ base64, fallbackText = "" }) => {
  const rows = useMemo(() => {
    const bytes = base64 ? decodeBase64ToBytes(base64) : textToBytes(fallbackText);
    const maxLen = Math.min(bytes.length, 65536); // Cap at 64KB for smooth 60fps view
    const lines: { offset: string; hex: string; ascii: string }[] = [];

    for (let i = 0; i < maxLen; i += 16) {
      const offset = i.toString(16).padStart(8, "0");
      const hexParts: string[] = [];
      let ascii = "";
      for (let j = 0; j < 16; j++) {
        if (i + j < maxLen) {
          const b = bytes[i + j];
          hexParts.push(b.toString(16).padStart(2, "0"));
          ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
        } else {
          hexParts.push("  ");
          ascii += " ";
        }
        if (j === 7) hexParts.push("");
      }
      lines.push({ offset, hex: hexParts.join(" "), ascii });
    }
    return { lines, truncated: bytes.length > maxLen, total: bytes.length };
  }, [base64, fallbackText]);

  if (rows.lines.length === 0) {
    return (
      <div
        className="h-full flex items-center justify-center text-xs"
        style={{ color: "var(--text-muted)" }}
      >
        暂无原始字节数据
      </div>
    );
  }

  return (
    <div
      className="h-full overflow-auto p-3 font-mono-code text-[12px] leading-relaxed select-text"
      style={{ backgroundColor: "var(--code-bg)" }}
    >
      {rows.lines.map((r) => (
        <div key={r.offset} className="flex gap-4 whitespace-pre">
          <span style={{ color: "var(--text-muted)" }}>{r.offset}</span>
          <span style={{ color: "var(--text-primary)" }}>{r.hex}</span>
          <span style={{ color: "var(--code-header)" }}>{r.ascii}</span>
        </div>
      ))}
      {rows.truncated && (
        <div className="mt-2 text-xs" style={{ color: "var(--text-muted)" }}>
          仅展示前 64 KB（总计 {rows.total} 字节）
        </div>
      )}
    </div>
  );
};
