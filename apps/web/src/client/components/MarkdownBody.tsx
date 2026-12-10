import { Check, Copy } from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

const SAFE_WEB_SCHEME_RE = new RegExp(
  `^(?:${["http", "https"].join("|")})://\\S+$`,
  "i",
);
const SAFE_MAIL_SCHEME_RE = new RegExp("^mailto:[^\\s<>]+$", "i");

export function sanitizeSafeMarkdownHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (SAFE_WEB_SCHEME_RE.test(trimmed) || SAFE_MAIL_SCHEME_RE.test(trimmed)) {
    return trimmed;
  }
  return null;
}

interface CodeBlockProps {
  readonly language: string;
  readonly code: string;
}

function CodeBlock({ language, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (): void => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="bc-code-block">
      <div className="bc-code-header">
        <span>{language || "code"}</span>
        <button
          type="button"
          className="bc-hover-btn"
          onClick={handleCopy}
          title="复制代码"
          style={{ fontSize: "11px", color: "var(--text-secondary)" }}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "已复制" : "复制"}</span>
        </button>
      </div>
      <pre className="bc-code-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function renderInlineTokens(
  text: string,
  onClickMention?: (handle: string) => void,
  onClickTag?: (tag: string) => void,
  allowLinks = true,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex =
    /(`[^`\n]+`|\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)|\*\*(?:[^*\n]+|\*(?!\*)[^*\n]*)+\*\*|\*[^\s*](?:[^*\n]*?[^\s*])?\*|(?:^|[^\w@])@[a-zA-Z0-9_]{2,32}|(?:^|[\s,，。；;])#[\p{L}\p{N}_-]{1,32})/gu;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    const raw = match[0];
    const startIdx = match.index;
    if (startIdx > lastIdx) {
      nodes.push(text.slice(lastIdx, startIdx));
    }

    if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push(
        <code key={`c_${String(keyCounter++)}`} className="bc-inline-code">
          {raw.slice(1, -1)}
        </code>,
      );
    } else if (raw.startsWith("[") && match[2] !== undefined && match[3] !== undefined) {
      const label = match[2];
      const rawUrl = match[3];
      const safeHref = allowLinks ? sanitizeSafeMarkdownHref(rawUrl) : null;
      if (safeHref) {
        nodes.push(
          <a
            key={`lnk_${String(keyCounter++)}`}
            href={safeHref}
            className="bc-md-link"
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {renderInlineTokens(label, onClickMention, onClickTag, false)}
          </a>,
        );
      } else {
        nodes.push(
          <span key={`ulnk_${String(keyCounter++)}`}>
            {renderInlineTokens(label, onClickMention, onClickTag, false)}
          </span>,
        );
      }
    } else if (raw.startsWith("**") && raw.endsWith("**") && raw.length > 4) {
      nodes.push(
        <strong key={`b_${String(keyCounter++)}`}>
          {renderInlineTokens(raw.slice(2, -2), onClickMention, onClickTag, allowLinks)}
        </strong>,
      );
    } else if (raw.startsWith("*") && raw.endsWith("*") && raw.length > 2) {
      nodes.push(
        <em key={`i_${String(keyCounter++)}`}>
          {renderInlineTokens(raw.slice(1, -1), onClickMention, onClickTag, allowLinks)}
        </em>,
      );
    } else {
      const atPos = raw.indexOf("@");
      const hashPos = raw.indexOf("#");
      if (atPos !== -1) {
        if (atPos > 0) nodes.push(raw.slice(0, atPos));
        const handle = raw.slice(atPos + 1).toLowerCase();
        nodes.push(
          <span
            key={`m_${String(keyCounter++)}`}
            className="bc-mention-token"
            onClick={(e) => {
              e.stopPropagation();
              onClickMention?.(handle);
            }}
          >
            @{handle}
          </span>,
        );
      } else if (hashPos !== -1) {
        if (hashPos > 0) nodes.push(raw.slice(0, hashPos));
        const tag = raw.slice(hashPos + 1);
        nodes.push(
          <span
            key={`t_${String(keyCounter++)}`}
            className="bc-hashtag-token"
            style={{ cursor: onClickTag ? "pointer" : undefined }}
            onClick={(e) => {
              if (!onClickTag) return;
              e.stopPropagation();
              onClickTag(tag);
            }}
          >
            #{tag}
          </span>,
        );
      } else {
        nodes.push(raw);
      }
    }

    lastIdx = startIdx + raw.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }

  return nodes;
}

type TableColAlign = "left" | "center" | "right" | undefined;

function splitGfmPipeRow(line: string): string[] {
  const escaped = line.trim().replace(/\\\|/g, "\uE000");
  let inner = escaped;
  if (inner.startsWith("|")) inner = inner.slice(1);
  if (inner.endsWith("|")) inner = inner.slice(0, -1);
  return inner.split("|").map((cell) => cell.split("\uE000").join("|").trim());
}

function parseGfmTableSeparator(line: string): readonly TableColAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return null;
  const cells = splitGfmPipeRow(trimmed);
  if (cells.length === 0) return null;
  const aligns: TableColAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) {
      return null;
    }
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) {
      aligns.push("center");
    } else if (right) {
      aligns.push("right");
    } else if (left) {
      aligns.push("left");
    } else {
      aligns.push(undefined);
    }
  }
  return aligns;
}

function parseTaskCheckboxPrefix(
  rawItem: string,
): { readonly checked: boolean; readonly rest: string } | null {
  const m = /^\[([ xX])\]\s+([\s\S]*)$/.exec(rawItem);
  if (!m) return null;
  return {
    checked: (m[1] ?? "").toLowerCase() === "x",
    rest: m[2] ?? "",
  };
}

export interface MarkdownBodyProps {
  readonly text: string;
  readonly onClickMention?: (handle: string) => void;
  readonly onClickTag?: (tag: string) => void;
  readonly streaming?: boolean;
}

export function MarkdownBody({
  text,
  onClickMention,
  onClickTag,
  streaming = false,
}: MarkdownBodyProps) {
  const segments: {
    readonly kind: "text" | "code";
    readonly content: string;
    readonly lang?: string;
  }[] = [];
  const fenceRegex = /```([^\n\r`]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ kind: "text", content: text.slice(lastIndex, match.index) });
    }
    segments.push({
      kind: "code",
      lang: (match[1] ?? "").trim() || "text",
      content: (match[2] ?? "").replace(/\r?\n$/, ""),
    });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", content: text.slice(lastIndex) });
  }

  const renderListItemBody = (itemText: string): ReactNode => {
    const task = parseTaskCheckboxPrefix(itemText);
    if (task) {
      return (
        <span className="bc-md-task-row">
          <input
            type="checkbox"
            className="bc-md-task-checkbox"
            checked={task.checked}
            readOnly
            tabIndex={-1}
            aria-label={task.checked ? "已完成项" : "待完成项"}
          />
          <span className={task.checked ? "bc-md-task-done" : undefined}>
            {renderInlineTokens(task.rest, onClickMention, onClickTag)}
          </span>
        </span>
      );
    }
    return renderInlineTokens(itemText, onClickMention, onClickTag);
  };

  const renderTextBlock = (block: string, segIdx: number): ReactNode => {
    const lines = block.replace(/\r\n/g, "\n").split("\n");
    const elements: ReactNode[] = [];
    let ulItems: string[] = [];
    let olItems: { readonly num: number; readonly text: string }[] = [];

    const flushUnorderedList = (): void => {
      if (ulItems.length === 0) return;
      const items = [...ulItems];
      ulItems = [];
      const hasTaskItems = items.some((it) => parseTaskCheckboxPrefix(it) !== null);
      elements.push(
        <ul
          key={`ul_${String(segIdx)}_${String(elements.length)}`}
          className={hasTaskItems ? "bc-md-task-list" : undefined}
        >
          {items.map((item, idx) => {
            const isTask = parseTaskCheckboxPrefix(item) !== null;
            return (
              <li key={idx} className={isTask ? "bc-md-task-item" : undefined}>
                {renderListItemBody(item)}
              </li>
            );
          })}
        </ul>,
      );
    };

    const flushOrderedList = (): void => {
      if (olItems.length === 0) return;
      const items = [...olItems];
      olItems = [];
      const startNum = items[0]?.num ?? 1;
      elements.push(
        <ol
          key={`ol_${String(segIdx)}_${String(elements.length)}`}
          start={startNum}
          className="bc-md-ol"
        >
          {items.map((item, idx) => (
            <li key={idx} value={item.num}>
              {renderListItemBody(item.text)}
            </li>
          ))}
        </ol>,
      );
    };

    const flushLists = (): void => {
      flushUnorderedList();
      flushOrderedList();
    };

    let i = 0;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();

      if (trimmed.length === 0) {
        flushLists();
        i += 1;
        continue;
      }

      // 1. GFM Pipe Table (`| Col 1 | Col 2 |` + separator `|---|---|`)
      const nextLine = lines[i + 1];
      const colAligns =
        trimmed.includes("|") && nextLine !== undefined
          ? parseGfmTableSeparator(nextLine)
          : null;
      if (colAligns) {
        flushLists();
        const headers = splitGfmPipeRow(line);
        const colCount = Math.max(headers.length, colAligns.length, 1);
        const normalizedHeaders: string[] = [];
        for (let c = 0; c < colCount; c += 1) {
          normalizedHeaders.push(headers[c] ?? "");
        }
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i] ?? "";
          const rowTrimmed = rowLine.trim();
          if (rowTrimmed.length === 0 || !rowTrimmed.includes("|")) {
            break;
          }
          const rawCells = splitGfmPipeRow(rowLine);
          const normalizedRow: string[] = [];
          for (let c = 0; c < colCount; c += 1) {
            normalizedRow.push(rawCells[c] ?? "");
          }
          rows.push(normalizedRow);
          i += 1;
        }

        const cellAlignStyle = (colIdx: number): CSSProperties | undefined => {
          const align = colAligns[colIdx];
          return align ? { textAlign: align } : undefined;
        };

        elements.push(
          <div
            key={`tbl_${String(segIdx)}_${String(elements.length)}`}
            className="bc-md-table-wrap"
          >
            <table className="bc-md-table">
              <thead>
                <tr>
                  {normalizedHeaders.map((hdr, cIdx) => (
                    <th key={cIdx} style={cellAlignStyle(cIdx)}>
                      {renderInlineTokens(hdr, onClickMention, onClickTag)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {normalizedHeaders.map((_, cIdx) => (
                      <td key={cIdx} style={cellAlignStyle(cIdx)}>
                        {renderInlineTokens(row[cIdx] ?? "", onClickMention, onClickTag)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }

      // 2. Blockquote (`> ...`)
      if (trimmed.startsWith(">")) {
        flushLists();
        const quoteLines: string[] = [];
        while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
          quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
          i += 1;
        }
        elements.push(
          <blockquote
            key={`bq_${String(segIdx)}_${String(elements.length)}`}
            className="bc-md-quote"
          >
            {quoteLines.map((qLine, qIdx) => (
              <div key={qIdx}>
                {qLine.length > 0
                  ? renderInlineTokens(qLine, onClickMention, onClickTag)
                  : "\u00A0"}
              </div>
            ))}
          </blockquote>,
        );
        continue;
      }

      // 3. Horizontal Rule (`---`, `***`, `___`)
      if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushLists();
        elements.push(
          <hr
            key={`hr_${String(segIdx)}_${String(i)}`}
            className="bc-md-hr"
          />,
        );
        i += 1;
        continue;
      }

      // 4. Headings (`#`..`######`)
      const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        flushLists();
        const level = (headingMatch[1] ?? "#").length;
        const headingText = headingMatch[2] ?? "";
        const content = renderInlineTokens(headingText, onClickMention, onClickTag);
        if (level <= 2) {
          elements.push(
            <h3 key={`h_${String(segIdx)}_${String(i)}`}>{content}</h3>,
          );
        } else {
          elements.push(
            <h4 key={`h_${String(segIdx)}_${String(i)}`}>{content}</h4>,
          );
        }
        i += 1;
        continue;
      }

      // 5. Ordered List (`1. 2. 3.`)
      const olMatch = /^(\d+)\.\s+(.+)$/.exec(trimmed);
      if (olMatch) {
        flushUnorderedList();
        const itemNum = Number.parseInt(olMatch[1] ?? "1", 10);
        olItems.push({
          num: Number.isFinite(itemNum) ? itemNum : 1,
          text: olMatch[2] ?? "",
        });
        i += 1;
        continue;
      }

      // 6. Unordered List (`- `, `* `, `• `, including `- [ ]` / `- [x]`)
      const ulMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
      if (ulMatch) {
        flushOrderedList();
        ulItems.push(ulMatch[1] ?? "");
        i += 1;
        continue;
      }

      // 7. Standard Paragraph
      flushLists();
      elements.push(
        <p key={`p_${String(segIdx)}_${String(i)}`}>
          {renderInlineTokens(line, onClickMention, onClickTag)}
        </p>,
      );
      i += 1;
    }

    flushLists();
    return elements;
  };

  return (
    <div className="bc-md">
      {segments.map((seg, idx) =>
        seg.kind === "code" ? (
          <CodeBlock
            key={`cb_${String(idx)}`}
            language={seg.lang ?? "text"}
            code={seg.content}
          />
        ) : (
          <div key={`tb_${String(idx)}`}>{renderTextBlock(seg.content, idx)}</div>
        ),
      )}
      {streaming ? <span className="bc-stream-cursor" aria-label="生成中" /> : null}
    </div>
  );
}
