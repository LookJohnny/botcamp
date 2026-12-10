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

// ─── Shared GFM Pipe Table, Variable-Length Fence & Indent Helpers ──────────

function findClosingBacktickRun(
  line: string,
  fromIdx: number,
  runLen: number,
  endIdx = line.length,
): number {
  let j = fromIdx;
  while (j < endIdx) {
    if (line[j] === "`") {
      let count = 1;
      while (j + count < endIdx && line[j + count] === "`") {
        count += 1;
      }
      if (count === runLen) {
        return j;
      }
      j += count;
      continue;
    }
    j += 1;
  }
  return -1;
}

/**
 * Checks whether a single line contains at least one unescaped `|` outside inline backtick spans.
 */
export function hasUnescapedGfmPipe(line: string): boolean {
  const deadBacktickLens = new Set<number>();
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let runLen = 1;
      while (i + runLen < line.length && line[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(line, i + runLen, runLen);
        if (closePos !== -1) {
          i = closePos + runLen;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      i += runLen;
      continue;
    }
    if (ch === "|") {
      return true;
    }
    i += 1;
  }
  return false;
}

/**
 * Character-by-character GFM pipe row splitter:
 * - Tracks backslash escapes (`\\`, `\|`, `` \` ``) with exact parity
 * - Tracks inline backtick code spans (`` `...` ``) so unescaped `|` inside code spans does not split cells
 * - Unescapes `\|` -> `|` inside cells so columns align identically across renderers and backend
 */
export function splitGfmPipeRow(line: string): string[] {
  const trimmed = line.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const rawSegments: string[] = [];
  const deadBacktickLens = new Set<number>();
  let current = "";
  let startedWithPipe = false;
  let endedWithUnescapedPipe = false;
  let i = 0;

  while (i < trimmed.length) {
    const ch = trimmed[i] ?? "";

    if (ch === "\\") {
      endedWithUnescapedPipe = false;
      const next = trimmed[i + 1];
      if (next === "|") {
        current += "|";
        i += 2;
        continue;
      }
      if (next === "\\") {
        current += "\\";
        i += 2;
        continue;
      }
      if (next === "`") {
        current += "\\`";
        i += 2;
        continue;
      }
      current += "\\";
      i += 1;
      continue;
    }

    if (ch === "`") {
      endedWithUnescapedPipe = false;
      let runLen = 1;
      while (i + runLen < trimmed.length && trimmed[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(trimmed, i + runLen, runLen);
        if (closePos !== -1) {
          const spanBody = trimmed
            .slice(i + runLen, closePos)
            .replace(/\\\|/g, "|");
          const ticks = "`".repeat(runLen);
          current += `${ticks}${spanBody}${ticks}`;
          i = closePos + runLen;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      current += "`".repeat(runLen);
      i += runLen;
      continue;
    }

    if (ch === "|") {
      if (i === 0) {
        startedWithPipe = true;
      }
      rawSegments.push(current);
      current = "";
      endedWithUnescapedPipe = true;
      i += 1;
      continue;
    }

    endedWithUnescapedPipe = false;
    current += ch;
    i += 1;
  }

  rawSegments.push(current);

  let startSlice = 0;
  let endSlice = rawSegments.length;
  if (startedWithPipe && endSlice > startSlice) {
    startSlice += 1;
  }
  if (endedWithUnescapedPipe && endSlice > startSlice) {
    endSlice -= 1;
  }

  return rawSegments.slice(startSlice, endSlice).map((cell) => cell.trim());
}

export type TableColAlign = "left" | "center" | "right" | undefined;

export function parseGfmTableSeparator(
  line: string,
): readonly TableColAlign[] | null {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !hasUnescapedGfmPipe(trimmed)) {
    return null;
  }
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

export interface MarkdownFenceSpec {
  readonly fenceChar: "`" | "~";
  readonly fenceLen: number;
  readonly lang: string;
}

export function parseMarkdownFenceOpen(
  rawLine: string,
): MarkdownFenceSpec | null {
  const match = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(rawLine);
  if (!match) return null;
  const fenceRun = match[1] ?? "";
  const rest = match[2] ?? "";
  const fenceChar = fenceRun[0] === "~" ? "~" : "`";
  if (fenceChar === "`" && rest.includes("`")) {
    return null;
  }
  const infoToken = rest.trim().split(/\s+/)[0] ?? "";
  return {
    fenceChar,
    fenceLen: fenceRun.length,
    lang: infoToken || "text",
  };
}

export function isMarkdownFenceClose(
  rawLine: string,
  spec: MarkdownFenceSpec,
): boolean {
  const trimmed = rawLine.trim();
  if (trimmed.length < spec.fenceLen || trimmed[0] !== spec.fenceChar) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== spec.fenceChar) {
      return false;
    }
  }
  return true;
}

export function measureLeadingIndentColumns(rawLine: string): {
  readonly indentCols: number;
  readonly rest: string;
} {
  let cols = 0;
  let i = 0;
  while (i < rawLine.length) {
    const ch = rawLine[i];
    if (ch === " ") {
      cols += 1;
      i += 1;
    } else if (ch === "\t") {
      cols += 4 - (cols % 4);
      i += 1;
    } else {
      break;
    }
  }
  return { indentCols: cols, rest: rawLine.slice(i) };
}

export function resolveNestedListDepth(
  indentCols: number,
  indentStack: number[],
): number {
  if (indentStack.length === 0) {
    indentStack.push(indentCols);
    return 0;
  }
  while (
    indentStack.length > 1 &&
    indentCols <= (indentStack[indentStack.length - 2] ?? 0)
  ) {
    indentStack.pop();
  }
  const topIndent = indentStack[indentStack.length - 1] ?? 0;
  if (indentCols >= topIndent + 2) {
    indentStack.push(indentCols);
  } else if (indentCols < topIndent && indentStack.length === 1) {
    indentStack[0] = indentCols;
  }
  return indentStack.length - 1;
}

// ─── Linear-Time O(N) Inline Markdown Scanner (Zero Backtracking) ───────────

interface BracketParenIndex {
  readonly closeBracketFor: ReadonlyMap<number, number>;
  readonly closeParenFor: ReadonlyMap<number, number>;
}

function buildBracketAndParenIndex(text: string): BracketParenIndex {
  const closeBracketFor = new Map<number, number>();
  const closeParenFor = new Map<number, number>();
  const bracketStack: number[] = [];
  const parenStack: number[] = [];
  const deadBacktickLens = new Set<number>();

  let lineEnd = text.indexOf("\n");
  if (lineEnd === -1) lineEnd = text.length;

  let i = 0;
  while (i < text.length) {
    if (i > lineEnd) {
      const nextNl = text.indexOf("\n", i);
      lineEnd = nextNl === -1 ? text.length : nextNl;
      deadBacktickLens.clear();
    }
    const ch = text[i] ?? "";

    if (ch === "\n" || ch === "\r") {
      bracketStack.length = 0;
      parenStack.length = 0;
      deadBacktickLens.clear();
      i += 1;
      continue;
    }

    if (ch === "\\") {
      i += 2;
      continue;
    }

    if (ch === "`") {
      let runLen = 1;
      while (i + runLen < lineEnd && text[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(text, i + runLen, runLen, lineEnd);
        if (closePos !== -1) {
          i = closePos + runLen;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      i += runLen;
      continue;
    }

    if (ch === "[") {
      bracketStack.push(i);
      i += 1;
      continue;
    }

    if (ch === "]") {
      const openB = bracketStack.pop();
      if (openB !== undefined) {
        closeBracketFor.set(openB, i);
        while (
          parenStack.length > 0 &&
          (parenStack[parenStack.length - 1] ?? -1) > openB
        ) {
          parenStack.pop();
        }
      }
      i += 1;
      continue;
    }

    if (ch === "(") {
      parenStack.push(i);
      i += 1;
      continue;
    }

    if (ch === ")") {
      const openP = parenStack.pop();
      if (openP !== undefined) {
        closeParenFor.set(openP, i);
      }
      i += 1;
      continue;
    }

    if (/\s/.test(ch)) {
      parenStack.length = 0;
    }

    i += 1;
  }

  return { closeBracketFor, closeParenFor };
}

function scanPaddedUrlDestination(
  text: string,
  openParenIdx: number,
  lineEnd: number,
): { readonly rawUrl: string; readonly closeParenIdx: number } | null {
  let k = openParenIdx + 1;
  while (k < lineEnd && (text[k] === " " || text[k] === "\t")) {
    k += 1;
  }
  const urlStart = k;
  let pDepth = 1;

  while (k < lineEnd) {
    const ch = text[k] ?? "";
    if (ch === "\\") {
      k += 2;
      continue;
    }
    if (ch === "(") {
      pDepth += 1;
      k += 1;
      continue;
    }
    if (ch === ")") {
      pDepth -= 1;
      if (pDepth === 0) {
        return {
          rawUrl: text
            .slice(urlStart, k)
            .replace(/\\\(/g, "(")
            .replace(/\\\)/g, ")"),
          closeParenIdx: k,
        };
      }
      k += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      const urlEnd = k;
      while (k < lineEnd && (text[k] === " " || text[k] === "\t")) {
        k += 1;
      }
      if (pDepth === 1 && k < lineEnd && text[k] === ")") {
        return {
          rawUrl: text
            .slice(urlStart, urlEnd)
            .replace(/\\\(/g, "(")
            .replace(/\\\)/g, ")"),
          closeParenIdx: k,
        };
      }
      return null;
    }
    k += 1;
  }

  return null;
}

const MENTION_HANDLE_PREFIX_RE = /^[a-zA-Z0-9_]{2,32}/;
const HASHTAG_TOKEN_PREFIX_RE = /^[\p{L}\p{N}_-]{1,32}/u;

export interface InlineFormatOptions {
  readonly allowLinks?: boolean | undefined;
  readonly enableMentionsAndTags?: boolean | undefined;
  readonly inlineCodeStyle?: CSSProperties | undefined;
  readonly strongStyle?: CSSProperties | undefined;
  readonly onClickMention?: ((handle: string) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
}

export function renderLinearInlineMarkdown(
  text: string,
  options: InlineFormatOptions = {},
): ReactNode[] {
  if (text.length === 0) {
    return [];
  }

  const allowLinks = options.allowLinks ?? true;
  const enableMentionsAndTags = options.enableMentionsAndTags ?? false;
  const { closeBracketFor, closeParenFor } = buildBracketAndParenIndex(text);

  const nodes: ReactNode[] = [];
  let keyCounter = 0;
  let plainStart = 0;
  const deadBacktickLens = new Set<number>();

  let lineEnd = text.indexOf("\n");
  if (lineEnd === -1) lineEnd = text.length;

  const flushPlain = (upTo: number): void => {
    if (upTo > plainStart) {
      nodes.push(text.slice(plainStart, upTo));
    }
  };

  let i = 0;
  while (i < text.length) {
    if (i > lineEnd) {
      const nextNl = text.indexOf("\n", i);
      lineEnd = nextNl === -1 ? text.length : nextNl;
      deadBacktickLens.clear();
    }

    const ch = text[i] ?? "";

    if (ch === "\n") {
      deadBacktickLens.clear();
      i += 1;
      continue;
    }

    // 1. Inline code span (`...` or ``...``)
    if (ch === "`") {
      let runLen = 1;
      while (i + runLen < lineEnd && text[i + runLen] === "`") {
        runLen += 1;
      }
      if (!deadBacktickLens.has(runLen)) {
        const closePos = findClosingBacktickRun(text, i + runLen, runLen, lineEnd);
        if (closePos !== -1 && closePos > i + runLen) {
          flushPlain(i);
          let codeInner = text.slice(i + runLen, closePos);
          if (
            runLen > 1 &&
            codeInner.length >= 2 &&
            codeInner.startsWith(" ") &&
            codeInner.endsWith(" ") &&
            codeInner.trim().length > 0
          ) {
            codeInner = codeInner.slice(1, -1);
          }
          nodes.push(
            <code
              key={`c_${String(keyCounter++)}`}
              className="bc-inline-code"
              style={options.inlineCodeStyle}
            >
              {codeInner}
            </code>,
          );
          i = closePos + runLen;
          plainStart = i;
          continue;
        }
        deadBacktickLens.add(runLen);
      }
      i += runLen;
      continue;
    }

    // 2. Markdown link `[label](url)` with multi-level balanced parentheses
    if (ch === "[") {
      const closeB = closeBracketFor.get(i);
      if (
        closeB !== undefined &&
        closeB > i + 1 &&
        text[closeB + 1] === "("
      ) {
        const openP = closeB + 1;
        const fastCloseP = closeParenFor.get(openP);
        let rawUrl: string | null = null;
        let closeP = -1;

        if (fastCloseP !== undefined && fastCloseP > openP + 1) {
          rawUrl = text
            .slice(openP + 1, fastCloseP)
            .replace(/\\\(/g, "(")
            .replace(/\\\)/g, ")");
          closeP = fastCloseP;
        } else if (
          text[openP + 1] === " " ||
          text[openP + 1] === "\t"
        ) {
          const padded = scanPaddedUrlDestination(text, openP, lineEnd);
          if (padded && padded.rawUrl.length > 0) {
            rawUrl = padded.rawUrl;
            closeP = padded.closeParenIdx;
          }
        }

        if (rawUrl !== null && closeP !== -1) {
          flushPlain(i);
          const label = text.slice(i + 1, closeB);
          const safeHref = allowLinks ? sanitizeSafeMarkdownHref(rawUrl) : null;
          const labelChildren = renderLinearInlineMarkdown(label, {
            ...options,
            allowLinks: false,
          });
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
                {labelChildren}
              </a>,
            );
          } else {
            nodes.push(
              <span key={`ulnk_${String(keyCounter++)}`}>{labelChildren}</span>,
            );
          }
          i = closeP + 1;
          plainStart = i;
          continue;
        }
      }
    }

    // 3. Bold `**...**` and Italic `*...*` (strictly linear scan, zero backtracking)
    if (ch === "*") {
      let starRun = 1;
      while (i + starRun < lineEnd && text[i + starRun] === "*") {
        starRun += 1;
      }

      if (starRun >= 4) {
        i += starRun;
        continue;
      }

      if (starRun >= 2) {
        let closeIdx = -1;
        let j = i + 2;
        while (j + 1 < lineEnd) {
          if (text[j] === "*" && text[j + 1] === "*") {
            closeIdx = j;
            break;
          }
          j += 1;
        }
        if (closeIdx > i + 2) {
          if (
            starRun === 3 &&
            closeIdx + 2 < lineEnd &&
            text[closeIdx + 2] === "*" &&
            closeIdx + 1 > i + 2
          ) {
            closeIdx += 1;
          }
          flushPlain(i);
          const innerBold = text.slice(i + 2, closeIdx);
          nodes.push(
            <strong
              key={`b_${String(keyCounter++)}`}
              style={options.strongStyle}
            >
              {renderLinearInlineMarkdown(innerBold, options)}
            </strong>,
          );
          i = closeIdx + 2;
          plainStart = i;
          continue;
        }
        // No closing `**` exists anywhere on the remainder of this line!
        if (starRun === 2) {
          i += 2;
          continue;
        }
      }

      if (
        starRun === 1 &&
        i + 1 < lineEnd &&
        text[i + 1] !== "*" &&
        !/\s/.test(text[i + 1] ?? "")
      ) {
        let nextStar = -1;
        let j = i + 2;
        while (j < lineEnd) {
          if (text[j] === "*") {
            nextStar = j;
            break;
          }
          j += 1;
        }
        if (
          nextStar !== -1 &&
          text[nextStar + 1] !== "*" &&
          !/\s/.test(text[nextStar - 1] ?? "")
        ) {
          flushPlain(i);
          const innerItalic = text.slice(i + 1, nextStar);
          nodes.push(
            <em key={`i_${String(keyCounter++)}`}>
              {renderLinearInlineMarkdown(innerItalic, options)}
            </em>,
          );
          i = nextStar + 1;
          plainStart = i;
          continue;
        }
      }

      i += starRun;
      continue;
    }

    // 4. @mention & #hashtag tokens (social / IM surfaces)
    if (enableMentionsAndTags && ch === "@") {
      const prevChar = i > 0 ? (text[i - 1] ?? "") : "";
      if (i === 0 || !/[\w@]/.test(prevChar)) {
        const candidate = text.slice(i + 1, i + 33);
        const m = MENTION_HANDLE_PREFIX_RE.exec(candidate);
        if (m) {
          const rawHandle = m[0];
          const handle = rawHandle.toLowerCase();
          flushPlain(i);
          nodes.push(
            <span
              key={`m_${String(keyCounter++)}`}
              className="bc-mention-token"
              onClick={(e) => {
                e.stopPropagation();
                options.onClickMention?.(handle);
              }}
            >
              @{handle}
            </span>,
          );
          i += 1 + rawHandle.length;
          plainStart = i;
          continue;
        }
      }
    }

    if (enableMentionsAndTags && ch === "#") {
      const prevChar = i > 0 ? (text[i - 1] ?? "") : "";
      if (i === 0 || /[\s,，。；;]/.test(prevChar)) {
        const candidate = text.slice(i + 1, i + 66);
        const m = HASHTAG_TOKEN_PREFIX_RE.exec(candidate);
        if (m) {
          const tag = m[0];
          flushPlain(i);
          nodes.push(
            <span
              key={`t_${String(keyCounter++)}`}
              className="bc-hashtag-token"
              style={{ cursor: options.onClickTag ? "pointer" : undefined }}
              onClick={(e) => {
                if (!options.onClickTag) return;
                e.stopPropagation();
                options.onClickTag(tag);
              }}
            >
              #{tag}
            </span>,
          );
          i += 1 + tag.length;
          plainStart = i;
          continue;
        }
      }
    }

    i += 1;
  }

  flushPlain(text.length);
  return nodes;
}

export function renderInlineTokens(
  text: string,
  onClickMention?: (handle: string) => void,
  onClickTag?: (tag: string) => void,
  allowLinks = true,
): ReactNode[] {
  return renderLinearInlineMarkdown(text, {
    allowLinks,
    enableMentionsAndTags: true,
    onClickMention,
    onClickTag,
  });
}

// ─── Code Block Component & Variable-Length Fence Segmenter ─────────────────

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

interface MarkdownSegment {
  readonly kind: "text" | "code";
  readonly content: string;
  readonly lang?: string;
}

function splitMarkdownIntoFenceSegments(text: string): MarkdownSegment[] {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const segments: MarkdownSegment[] = [];
  let textBuffer: string[] = [];
  let codeBuffer: string[] = [];
  let activeFence: MarkdownFenceSpec | null = null;

  const flushText = (): void => {
    if (textBuffer.length === 0) return;
    segments.push({ kind: "text", content: textBuffer.join("\n") });
    textBuffer = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (activeFence === null) {
      const openSpec = parseMarkdownFenceOpen(line);
      if (openSpec) {
        flushText();
        activeFence = openSpec;
        codeBuffer = [];
        continue;
      }
      textBuffer.push(line);
    } else {
      if (isMarkdownFenceClose(line, activeFence)) {
        segments.push({
          kind: "code",
          lang: activeFence.lang,
          content: codeBuffer.join("\n"),
        });
        activeFence = null;
        codeBuffer = [];
      } else {
        codeBuffer.push(line);
      }
    }
  }

  if (activeFence !== null) {
    segments.push({
      kind: "code",
      lang: activeFence.lang,
      content: codeBuffer.join("\n"),
    });
  } else {
    flushText();
  }

  return segments;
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

interface FlatListItem {
  readonly kind: "ul" | "ol";
  readonly num: number;
  readonly text: string;
  readonly depth: number;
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
  const segments = splitMarkdownIntoFenceSegments(text);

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

  const renderNestedListSlice = (
    items: readonly FlatListItem[],
    keyPrefix: string,
  ): ReactNode[] => {
    if (items.length === 0) return [];
    const baseDepth = items.reduce(
      (min, it) => (it.depth < min ? it.depth : min),
      items[0]?.depth ?? 0,
    );

    interface GroupedTopItem {
      readonly item: FlatListItem;
      readonly children: FlatListItem[];
    }

    const runs: {
      readonly kind: "ul" | "ol";
      readonly entries: GroupedTopItem[];
    }[] = [];

    let idx = 0;
    while (idx < items.length) {
      const current = items[idx];
      if (!current) {
        idx += 1;
        continue;
      }
      const children: FlatListItem[] = [];
      let childIdx = idx + 1;
      while (childIdx < items.length) {
        const nextItem = items[childIdx];
        if (!nextItem || nextItem.depth <= baseDepth) {
          break;
        }
        children.push(nextItem);
        childIdx += 1;
      }

      const lastRun = runs[runs.length - 1];
      if (lastRun && lastRun.kind === current.kind) {
        lastRun.entries.push({ item: current, children });
      } else {
        runs.push({
          kind: current.kind,
          entries: [{ item: current, children }],
        });
      }
      idx = childIdx;
    }

    return runs.map((run, runIdx) => {
      const listKey = `${keyPrefix}_${run.kind}_${String(runIdx)}`;
      if (run.kind === "ol") {
        const startNum = run.entries[0]?.item.num ?? 1;
        return (
          <ol key={listKey} start={startNum} className="bc-md-ol">
            {run.entries.map((entry, entryIdx) => (
              <li key={entryIdx} value={entry.item.num}>
                {renderListItemBody(entry.item.text)}
                {entry.children.length > 0
                  ? renderNestedListSlice(
                      entry.children,
                      `${listKey}_c${String(entryIdx)}`,
                    )
                  : null}
              </li>
            ))}
          </ol>
        );
      }

      const hasTaskItems = run.entries.some(
        (e) => parseTaskCheckboxPrefix(e.item.text) !== null,
      );
      return (
        <ul
          key={listKey}
          className={hasTaskItems ? "bc-md-task-list" : undefined}
        >
          {run.entries.map((entry, entryIdx) => {
            const isTask = parseTaskCheckboxPrefix(entry.item.text) !== null;
            return (
              <li
                key={entryIdx}
                className={isTask ? "bc-md-task-item" : undefined}
              >
                {renderListItemBody(entry.item.text)}
                {entry.children.length > 0
                  ? renderNestedListSlice(
                      entry.children,
                      `${listKey}_c${String(entryIdx)}`,
                    )
                  : null}
              </li>
            );
          })}
        </ul>
      );
    });
  };

  const renderTextBlock = (block: string, segIdx: number): ReactNode => {
    const lines = block.replace(/\r\n/g, "\n").split("\n");
    const elements: ReactNode[] = [];
    let listItems: FlatListItem[] = [];
    let listIndentStack: number[] = [];

    const flushLists = (): void => {
      if (listItems.length === 0) return;
      const snapshot = [...listItems];
      listItems = [];
      listIndentStack = [];
      const rendered = renderNestedListSlice(
        snapshot,
        `lst_${String(segIdx)}_${String(elements.length)}`,
      );
      elements.push(...rendered);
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
        hasUnescapedGfmPipe(trimmed) && nextLine !== undefined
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
          if (rowTrimmed.length === 0 || !hasUnescapedGfmPipe(rowTrimmed)) {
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

      // 5. Ordered & Unordered Lists (preserving leading indentation depth)
      const { indentCols, rest } = measureLeadingIndentColumns(line);
      const olMatch = /^(\d+)\.\s+(.+)$/.exec(rest);
      if (olMatch) {
        const depth = resolveNestedListDepth(indentCols, listIndentStack);
        const itemNum = Number.parseInt(olMatch[1] ?? "1", 10);
        listItems.push({
          kind: "ol",
          num: Number.isFinite(itemNum) ? itemNum : 1,
          text: olMatch[2] ?? "",
          depth,
        });
        i += 1;
        continue;
      }

      const ulMatch = /^[-*•]\s+(.+)$/.exec(rest);
      if (ulMatch) {
        const depth = resolveNestedListDepth(indentCols, listIndentStack);
        listItems.push({
          kind: "ul",
          num: 1,
          text: ulMatch[1] ?? "",
          depth,
        });
        i += 1;
        continue;
      }

      // 6. Standard Paragraph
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
