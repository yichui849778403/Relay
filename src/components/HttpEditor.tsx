import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import { EditorState, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  keymap,
  lineNumbers,
  highlightActiveLine,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { Copy, Check } from "lucide-react";
import { inspectSelectedText, type QuickDecodeResult } from "../lib/httpFormat";

export interface HttpEditorHandle {
  wrapSelectionWithFuzzMarker: () => boolean;
  getSelectedText: () => string;
}

interface HttpEditorProps {
  value: string;
  onChange?: (val: string) => void;
  readOnly?: boolean;
  lineWrap?: boolean;
  placeholder?: string;
}

const decMethod = Decoration.mark({ class: "http-tok-method" });
const decHeader = Decoration.mark({ class: "http-tok-header" });
const decUrl = Decoration.mark({ class: "http-tok-url" });
const decVersion = Decoration.mark({ class: "http-tok-version" });
const decStatusOk = Decoration.mark({ class: "http-tok-status-ok" });
const decStatusRedir = Decoration.mark({ class: "http-tok-status-redir" });
const decStatusErr = Decoration.mark({ class: "http-tok-status-err" });
const decFuzz = Decoration.mark({ class: "http-tok-fuzz" });

function buildHttpDecorations(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  const doc = view.state.doc;
  const totalLines = doc.lines;
  const spans: { from: number; to: number; dec: Decoration }[] = [];

  let inHeaders = true;
  const maxHeaderLines = Math.min(totalLines, 120);

  for (let i = 1; i <= maxHeaderLines; i++) {
    const line = doc.line(i);
    const text = line.text;
    if (i === 1) {
      // Request line: METHOD PATH HTTP/1.1  OR  Response line: HTTP/1.1 200 OK
      const reqMatch = /^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|TRACE|CONNECT)\s+(\S+)(\s+HTTP\/\S+)?/i.exec(
        text
      );
      if (reqMatch) {
        spans.push({ from: line.from, to: line.from + reqMatch[1].length, dec: decMethod });
        const urlStart = text.indexOf(reqMatch[2], reqMatch[1].length);
        if (urlStart !== -1) {
          spans.push({
            from: line.from + urlStart,
            to: line.from + urlStart + reqMatch[2].length,
            dec: decUrl,
          });
        }
        if (reqMatch[3]) {
          const vStart = text.lastIndexOf(reqMatch[3].trim());
          if (vStart !== -1) {
            spans.push({ from: line.from + vStart, to: line.to, dec: decVersion });
          }
        }
        continue;
      }

      const resMatch = /^(HTTP\/\S+)\s+(\d{3})(.*)$/i.exec(text);
      if (resMatch) {
        spans.push({ from: line.from, to: line.from + resMatch[1].length, dec: decVersion });
        const code = parseInt(resMatch[2], 10);
        const codeStart = text.indexOf(resMatch[2], resMatch[1].length);
        const dec =
          code >= 200 && code < 300
            ? decStatusOk
            : code >= 300 && code < 400
              ? decStatusRedir
              : decStatusErr;
        if (codeStart !== -1) {
          spans.push({
            from: line.from + codeStart,
            to: line.to,
            dec,
          });
        }
        continue;
      }
    }

    if (inHeaders) {
      if (text.trim() === "") {
        inHeaders = false;
        continue;
      }
      const colonIdx = text.indexOf(":");
      if (colonIdx > 0 && colonIdx < 64) {
        spans.push({ from: line.from, to: line.from + colonIdx + 1, dec: decHeader });
      }
    }
  }

  // Highlight all §...§ fuzz markers in visible viewport
  for (const { from, to } of view.visibleRanges) {
    const slice = doc.sliceString(from, to);
    const re = /§[^§\r\n]*§/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(slice)) !== null) {
      spans.push({
        from: from + m.index,
        to: from + m.index + m[0].length,
        dec: decFuzz,
      });
    }
  }

  // Sort by start offset and prevent overlapping crash
  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  let lastEnd = -1;
  for (const s of spans) {
    if (s.from >= lastEnd && s.to > s.from) {
      builder.add(s.from, s.to, s.dec);
      lastEnd = s.to;
    }
  }

  return builder.finish();
}

const httpHighlightPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildHttpDecorations(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildHttpDecorations(update.view);
      }
    }
  },
  {
    decorations: (v) => v.decorations,
  }
);

export const HttpEditor = React.forwardRef<HttpEditorHandle, HttpEditorProps>(
  ({ value, onChange, readOnly = false, lineWrap = true, placeholder }, ref) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const viewRef = useRef<EditorView | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    const [decodedPopup, setDecodedPopup] = useState<QuickDecodeResult[]>([]);
    const [copiedIdx, setCopiedIdx] = useState<number | null>(null);

    useImperativeHandle(ref, () => ({
      wrapSelectionWithFuzzMarker: () => {
        const view = viewRef.current;
        if (!view || readOnly) return false;
        const sel = view.state.selection.main;
        const selected = view.state.sliceDoc(sel.from, sel.to);
        let replacement: string;
        if (selected.startsWith("§") && selected.endsWith("§") && selected.length >= 2) {
          replacement = selected.slice(1, -1);
        } else if (selected) {
          replacement = `§${selected.replace(/§/g, "")}§`;
        } else {
          replacement = "§payload§";
        }
        view.dispatch({
          changes: { from: sel.from, to: sel.to, insert: replacement },
          selection: { anchor: sel.from + replacement.length },
        });
        view.focus();
        return true;
      },
      getSelectedText: () => {
        const view = viewRef.current;
        if (!view) return "";
        const sel = view.state.selection.main;
        return view.state.sliceDoc(sel.from, sel.to);
      },
    }));

    useEffect(() => {
      if (!containerRef.current) return;

      const extensions = [
        lineNumbers(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        httpHighlightPlugin,
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        ...(lineWrap ? [EditorView.lineWrapping] : []),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && onChangeRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet) {
            const sel = update.state.selection.main;
            if (!sel.empty && sel.to - sel.from >= 2 && sel.to - sel.from <= 2000) {
              const selected = update.state.sliceDoc(sel.from, sel.to);
              setDecodedPopup(inspectSelectedText(selected));
            } else {
              setDecodedPopup([]);
            }
          }
        }),
      ];

      const view = new EditorView({
        state: EditorState.create({ doc: value, extensions }),
        parent: containerRef.current,
      });

      viewRef.current = view;
      return () => {
        view.destroy();
        viewRef.current = null;
      };
      // Recreate only when readOnly or lineWrap changes
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [readOnly, lineWrap]);

    // Sync external value changes without losing cursor unnecessarily
    useEffect(() => {
      const view = viewRef.current;
      if (!view) return;
      const cur = view.state.doc.toString();
      if (cur !== value) {
        view.dispatch({
          changes: { from: 0, to: cur.length, insert: value },
        });
      }
    }, [value]);

    const copyDecoded = (idx: number, val: string) => {
      navigator.clipboard.writeText(val).catch(() => {});
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx(null), 1200);
    };

    return (
      <div className="relative h-full w-full overflow-hidden">
        {!value && placeholder && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs select-none z-10"
            style={{ color: "var(--text-muted)" }}
          >
            {placeholder}
          </div>
        )}
        <div ref={containerRef} className="h-full w-full" />

        {/* Subtle inline codec helper bar when text is selected */}
        {decodedPopup.length > 0 && (
          <div
            className="absolute bottom-2 right-3 left-10 z-20 rounded-lg border px-2.5 py-2 shadow-lg backdrop-blur-md flex flex-col gap-1.5 max-h-40 overflow-auto"
            style={{
              backgroundColor: "var(--bg-surface)",
              borderColor: "var(--border-strong)",
            }}
          >
            {decodedPopup.map((item, idx) => (
              <div key={item.label} className="flex items-start gap-2 text-[11.5px]">
                <span
                  className="shrink-0 px-1.5 py-0.5 rounded font-medium text-[10.5px]"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {item.label}
                </span>
                <pre
                  className="flex-1 m-0 font-mono-code whitespace-pre-wrap break-all leading-snug"
                  style={{ color: "var(--text-primary)" }}
                >
                  {item.value}
                </pre>
                <button
                  onClick={() => copyDecoded(idx, item.value)}
                  className="shrink-0 p-1 rounded hover:opacity-80 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                  title="复制解码结果"
                >
                  {copiedIdx === idx ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
);

HttpEditor.displayName = "HttpEditor";
