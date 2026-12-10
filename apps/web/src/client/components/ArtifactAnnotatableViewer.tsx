import {
  Check,
  Code2,
  Copy,
  FileText,
  Globe,
  MessageSquarePlus,
  MousePointerClick,
  Plus,
  Send,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, MouseEvent as ReactMouseEvent, ReactNode } from "react";

// ─── Exported Contracts ─────────────────────────────────────────────────────

export type ArtifactAnchorKind =
  | "text_quote"
  | "line_range"
  | "table_cells"
  | "dom_element";

export interface ArtifactInlineAnnotation {
  readonly annotation_id: string;
  readonly artifact_filename: string;
  readonly anchor_kind: ArtifactAnchorKind;
  readonly excerpt: string;
  readonly line_start?: number;
  readonly line_end?: number;
  readonly selector?: string;
  readonly instruction: string;
}

/**
 * Draft pin queued in the viewer before batch submission.
 * Exported so `InspectorDrawer.tsx` or parent stages can inspect or wire draft pins seamlessly.
 */
export interface AnnotatableDraftPin extends ArtifactInlineAnnotation {
  readonly label?: string;
}

export interface ArtifactAnnotatableViewerProps {
  readonly filename: string;
  readonly language: string;
  readonly content: string;
  readonly previousContent?: string | null | undefined;
  readonly unifiedDiff?: string | null | undefined;
  readonly revisionNumber?: number | undefined;
  readonly busy?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onDraftPinsChange?:
    | ((pins: readonly AnnotatableDraftPin[]) => void)
    | undefined;
  readonly onSubmitAnnotations: (
    annotations: readonly ArtifactInlineAnnotation[],
    summaryNote?: string,
  ) => Promise<void> | void;
}

// ─── Internal Surface & Parsing Types ───────────────────────────────────────

type DetectedSurfaceKind = "doc" | "table" | "web" | "code";
type ActiveViewerTab = "preview" | "changes" | "source";

interface ParsedTableData {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly headerLine?: number;
  readonly rowLines?: readonly number[];
}

type RichBlock =
  | {
      readonly kind: "heading";
      readonly blockIndex: number;
      readonly level: 1 | 2 | 3 | 4;
      readonly text: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | {
      readonly kind: "paragraph";
      readonly blockIndex: number;
      readonly text: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | {
      readonly kind: "list_item";
      readonly blockIndex: number;
      readonly marker: string;
      readonly text: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | {
      readonly kind: "blockquote";
      readonly blockIndex: number;
      readonly text: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | {
      readonly kind: "code";
      readonly blockIndex: number;
      readonly lang: string;
      readonly code: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    }
  | {
      readonly kind: "table";
      readonly blockIndex: number;
      readonly table: ParsedTableData;
      readonly rawExcerpt: string;
      readonly lineStart: number;
      readonly lineEnd: number;
    };

interface DraftTarget {
  readonly anchor_kind: ArtifactAnchorKind;
  readonly label: string;
  readonly excerpt: string;
  readonly line_start?: number;
  readonly line_end?: number;
  readonly selector?: string;
}

interface SelectionFloatingState {
  readonly text: string;
  readonly top: number;
  readonly left: number;
  readonly lineStart?: number;
  readonly lineEnd?: number;
}

type HumanDiffSegment =
  | {
      readonly kind: "unchanged";
      readonly lines: readonly string[];
    }
  | {
      readonly kind: "changed";
      readonly removedLines: readonly string[];
      readonly addedLines: readonly string[];
    };

// ─── Suggestion Chips by Surface / Anchor Kind ──────────────────────────────

const DOC_SUGGESTIONS: readonly string[] = [
  "再精炼简洁一些",
  "改成客户易懂的大白话",
  "补充具体数据占位",
  "语气更专业稳重一些",
];

const TABLE_SUGGESTIONS: readonly string[] = [
  "补上同比变化列",
  "按金额从高到低排",
  "增加合计汇总行",
  "标记异常波动数据",
];

const WEB_SUGGESTIONS: readonly string[] = [
  "按钮颜色改深一点",
  "字号调大更醒目",
  "间距放宽更有呼吸感",
  "文案改得更有号召力",
];

const CODE_SUGGESTIONS: readonly string[] = [
  "补充空值与异常兜底",
  "拆成更易读的小函数",
  "加上简明中文注释",
  "精简重复逻辑",
];

function suggestionsForTarget(
  surface: DetectedSurfaceKind,
  anchorKind: ArtifactAnchorKind,
): readonly string[] {
  if (anchorKind === "table_cells" || surface === "table") {
    return TABLE_SUGGESTIONS;
  }
  if (anchorKind === "dom_element" || surface === "web") {
    return WEB_SUGGESTIONS;
  }
  if (anchorKind === "line_range" || surface === "code") {
    return CODE_SUGGESTIONS;
  }
  return DOC_SUGGESTIONS;
}

// ─── Surface Auto-Detection ─────────────────────────────────────────────────

function detectSurfaceKind(
  filename: string,
  language: string,
  content: string,
): DetectedSurfaceKind {
  const lowerName = filename.trim().toLowerCase();
  const lowerLang = language.trim().toLowerCase();
  const trimmed = content.trimStart();

  if (
    lowerName.endsWith(".csv") ||
    lowerName.endsWith(".tsv") ||
    lowerLang === "csv" ||
    lowerLang === "tsv"
  ) {
    return "table";
  }

  if (
    lowerName.endsWith(".html") ||
    lowerName.endsWith(".htm") ||
    lowerName.endsWith(".svg") ||
    lowerLang === "html" ||
    lowerLang === "htm" ||
    lowerLang === "svg" ||
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<(?:html|svg)\b/i.test(trimmed)
  ) {
    return "web";
  }

  if (
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown") ||
    lowerName.endsWith(".mdx") ||
    lowerName.endsWith(".txt") ||
    lowerName.endsWith(".rst") ||
    lowerLang === "markdown" ||
    lowerLang === "md" ||
    lowerLang === "text" ||
    lowerLang === "plaintext" ||
    lowerLang === "prose" ||
    lowerLang === ""
  ) {
    return "doc";
  }

  const codeExtMatch =
    /\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|cpp|h|cs|sql|sh|bash|zsh|json|yaml|yml|toml|css|scss)$/.test(
      lowerName,
    );
  if (codeExtMatch) {
    return "code";
  }

  return "doc";
}

function truncateSnippet(raw: string, maxChars = 84): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, maxChars)}…`;
}

// ─── Inline Markdown Formatter (Clean & Safe) ───────────────────────────────

const VIEWER_SAFE_WEB_SCHEME_RE = new RegExp(
  `^(?:${["http", "https"].join("|")})://\\S+$`,
  "i",
);
const VIEWER_SAFE_MAIL_SCHEME_RE = new RegExp("^mailto:[^\\s<>]+$", "i");

function sanitizeViewerLinkHref(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (
    VIEWER_SAFE_WEB_SCHEME_RE.test(trimmed) ||
    VIEWER_SAFE_MAIL_SCHEME_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

function renderFormattedInline(text: string, allowLinks = true): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex =
    /(`[^`\n]+`|\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)|\*\*(?:[^*\n]+|\*(?!\*)[^*\n]*)+\*\*|\*[^\s*](?:[^*\n]*?[^\s*])?\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let k = 0;

  while ((match = regex.exec(text)) !== null) {
    const token = match[0];
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    if (token.startsWith("`") && token.endsWith("`")) {
      nodes.push(
        <code
          key={`c_${String(k++)}`}
          className="bc-inline-code"
          style={{
            padding: "1px 5px",
            borderRadius: 5,
            background: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            fontSize: "0.9em",
            whiteSpace: "nowrap",
          }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      token.startsWith("[") &&
      match[2] !== undefined &&
      match[3] !== undefined
    ) {
      const label = match[2];
      const rawUrl = match[3];
      const safeHref = allowLinks ? sanitizeViewerLinkHref(rawUrl) : null;
      if (safeHref) {
        nodes.push(
          <a
            key={`lnk_${String(k++)}`}
            href={safeHref}
            className="bc-md-link"
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
          >
            {renderFormattedInline(label, false)}
          </a>,
        );
      } else {
        nodes.push(
          <span key={`ulnk_${String(k++)}`}>
            {renderFormattedInline(label, false)}
          </span>,
        );
      }
    } else if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
      nodes.push(
        <strong key={`b_${String(k++)}`} style={{ fontWeight: 700 }}>
          {renderFormattedInline(token.slice(2, -2), allowLinks)}
        </strong>,
      );
    } else if (token.startsWith("*") && token.endsWith("*") && token.length > 2) {
      nodes.push(
        <em key={`i_${String(k++)}`}>
          {renderFormattedInline(token.slice(1, -1), allowLinks)}
        </em>,
      );
    } else {
      nodes.push(token);
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

// ─── CSV / TSV & Markdown Pipe Table Parsers ────────────────────────────────

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i] ?? "";
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseCsvOrTsvTable(
  content: string,
  filename: string,
  language: string,
): ParsedTableData {
  const rawLines = content.replace(/\r\n/g, "\n").split("\n");
  const nonEmptyEntries: { readonly lineNo: number; readonly text: string }[] =
    [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const text = rawLines[i] ?? "";
    if (text.trim().length > 0) {
      nonEmptyEntries.push({ lineNo: i + 1, text });
    }
  }

  if (nonEmptyEntries.length === 0) {
    return { headers: ["列 1"], rows: [] };
  }

  const firstEntry = nonEmptyEntries[0];
  const isTsv =
    filename.toLowerCase().endsWith(".tsv") ||
    language.toLowerCase() === "tsv" ||
    ((firstEntry?.text.includes("\t") ?? false) &&
      !(firstEntry?.text.includes(",") ?? false));
  const delimiter = isTsv ? "\t" : ",";

  const rawHeaders = splitDelimitedLine(firstEntry?.text ?? "", delimiter);
  const colCount = Math.max(1, rawHeaders.length);
  const headers = rawHeaders.map((h, idx) => h || `列 ${String(idx + 1)}`);

  const rows: string[][] = [];
  const rowLines: number[] = [];
  for (let r = 1; r < nonEmptyEntries.length; r += 1) {
    const entry = nonEmptyEntries[r];
    if (!entry) continue;
    const parsed = splitDelimitedLine(entry.text, delimiter);
    const normalized: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      normalized.push(parsed[c] ?? "");
    }
    rows.push(normalized);
    rowLines.push(entry.lineNo);
  }

  return {
    headers,
    rows,
    ...(firstEntry ? { headerLine: firstEntry.lineNo } : {}),
    rowLines,
  };
}

function splitMarkdownPipeRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
  const cells = splitMarkdownPipeRow(trimmed);
  if (cells.length === 0) return false;
  return cells.every((c) => /^:?-{2,}:?$/.test(c));
}

// ─── Rich Document Block Parser ─────────────────────────────────────────────

function parseRichDocumentBlocks(content: string): RichBlock[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const blocks: RichBlock[] = [];
  let blockIndex = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fenceMatch = /^```([^\s`]*)/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "text";
      const startLine = i + 1;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      const endLine = Math.min(lines.length, i + 1);
      if (i < lines.length) {
        i += 1;
      }
      blocks.push({
        kind: "code",
        blockIndex: blockIndex++,
        lang,
        code: codeLines.join("\n"),
        lineStart: startLine,
        lineEnd: endLine,
      });
      continue;
    }

    // 2. Markdown pipe table
    const nextLine = lines[i + 1];
    if (
      trimmed.includes("|") &&
      nextLine !== undefined &&
      isMarkdownTableSeparator(nextLine)
    ) {
      const startLine = i + 1;
      const rawHeaders = splitMarkdownPipeRow(line);
      const colCount = Math.max(1, rawHeaders.length);
      const headers = rawHeaders.map((h, idx) => h || `列 ${String(idx + 1)}`);
      const rows: string[][] = [];
      const rowLines: number[] = [];
      const rawTableLines: string[] = [line, nextLine];
      i += 2;
      while (i < lines.length) {
        const rowCandidate = lines[i] ?? "";
        if (
          rowCandidate.trim().length === 0 ||
          !rowCandidate.includes("|")
        ) {
          break;
        }
        rawTableLines.push(rowCandidate);
        const cells = splitMarkdownPipeRow(rowCandidate);
        const normalized: string[] = [];
        for (let c = 0; c < colCount; c += 1) {
          normalized.push(cells[c] ?? "");
        }
        rows.push(normalized);
        rowLines.push(i + 1);
        i += 1;
      }
      blocks.push({
        kind: "table",
        blockIndex: blockIndex++,
        table: {
          headers,
          rows,
          headerLine: startLine,
          rowLines,
        },
        rawExcerpt: rawTableLines.slice(0, 3).join(" "),
        lineStart: startLine,
        lineEnd: i,
      });
      continue;
    }

    // 3. Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? "#";
      const headingText = headingMatch[2] ?? trimmed;
      const level = Math.min(4, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4;
      blocks.push({
        kind: "heading",
        blockIndex: blockIndex++,
        level,
        text: headingText.trim(),
        lineStart: i + 1,
        lineEnd: i + 1,
      });
      i += 1;
      continue;
    }

    // 4. Bullet or numbered list item (each item selectable as its own block)
    const listMatch = /^([-*•]|\d+\.)\s+(.+)$/.exec(trimmed);
    if (listMatch) {
      const rawMarker = listMatch[1] ?? "•";
      const marker = /^\d+\.$/.test(rawMarker) ? rawMarker : "•";
      const itemText = listMatch[2] ?? "";
      blocks.push({
        kind: "list_item",
        blockIndex: blockIndex++,
        marker,
        text: itemText.trim(),
        lineStart: i + 1,
        lineEnd: i + 1,
      });
      i += 1;
      continue;
    }

    // 5. Blockquote
    if (trimmed.startsWith(">")) {
      const startLine = i + 1;
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({
        kind: "blockquote",
        blockIndex: blockIndex++,
        text: quoteLines.join("\n"),
        lineStart: startLine,
        lineEnd: i,
      });
      continue;
    }

    // 6. Horizontal rule -> skip visual divider line
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      i += 1;
      continue;
    }

    // 7. Standard paragraph (consecutive prose lines)
    const startLine = i + 1;
    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length) {
      const peek = (lines[i] ?? "").trim();
      if (
        peek.length === 0 ||
        peek.startsWith("```") ||
        peek.startsWith("#") ||
        peek.startsWith(">") ||
        /^([-*•]|\d+\.)\s+/.test(peek) ||
        (peek.includes("|") &&
          lines[i + 1] !== undefined &&
          isMarkdownTableSeparator(lines[i + 1] ?? ""))
      ) {
        break;
      }
      paraLines.push(peek);
      i += 1;
    }
    blocks.push({
      kind: "paragraph",
      blockIndex: blockIndex++,
      text: paraLines.join(" "),
      lineStart: startLine,
      lineEnd: i,
    });
  }

  return blocks;
}

// ─── Human-Friendly Diff Builder (Zero Raw Git Headers!) ────────────────────

function computeHumanDiffFromContents(
  previousContent: string,
  nextContent: string,
): HumanDiffSegment[] {
  const oldLines = previousContent
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ""));
  const newLines = nextContent
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((l, idx, arr) => !(idx === arr.length - 1 && l === ""));

  // Fast LCS for normal deliverables (<= 500 lines each), prefix/suffix fallback for huge files
  if (oldLines.length * newLines.length > 250_000) {
    let prefix = 0;
    while (
      prefix < oldLines.length &&
      prefix < newLines.length &&
      oldLines[prefix] === newLines[prefix]
    ) {
      prefix += 1;
    }
    let oldEnd = oldLines.length - 1;
    let newEnd = newLines.length - 1;
    while (
      oldEnd >= prefix &&
      newEnd >= prefix &&
      oldLines[oldEnd] === newLines[newEnd]
    ) {
      oldEnd -= 1;
      newEnd -= 1;
    }
    const segments: HumanDiffSegment[] = [];
    if (prefix > 0) {
      segments.push({ kind: "unchanged", lines: oldLines.slice(0, prefix) });
    }
    const removed = oldLines.slice(prefix, oldEnd + 1);
    const added = newLines.slice(prefix, newEnd + 1);
    if (removed.length > 0 || added.length > 0) {
      segments.push({
        kind: "changed",
        removedLines: removed,
        addedLines: added,
      });
    }
    if (oldEnd + 1 < oldLines.length) {
      segments.push({
        kind: "unchanged",
        lines: oldLines.slice(oldEnd + 1),
      });
    }
    return segments;
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint16Array[] = Array.from(
    { length: m + 1 },
    () => new Uint16Array(n + 1),
  );

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i];
    const nextRow = dp[i + 1];
    if (!row || !nextRow) continue;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        const down = nextRow[j] ?? 0;
        const right = row[j + 1] ?? 0;
        row[j] = down >= right ? down : right;
      }
    }
  }

  const rawOps: { readonly op: "eq" | "del" | "add"; readonly line: string }[] =
    [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    const oldLine = oldLines[i] ?? "";
    const newLine = newLines[j] ?? "";
    if (oldLine === newLine) {
      rawOps.push({ op: "eq", line: oldLine });
      i += 1;
      j += 1;
    } else if ((dp[i + 1]?.[j] ?? 0) >= (dp[i]?.[j + 1] ?? 0)) {
      rawOps.push({ op: "del", line: oldLine });
      i += 1;
    } else {
      rawOps.push({ op: "add", line: newLine });
      j += 1;
    }
  }
  while (i < m) {
    rawOps.push({ op: "del", line: oldLines[i] ?? "" });
    i += 1;
  }
  while (j < n) {
    rawOps.push({ op: "add", line: newLines[j] ?? "" });
    j += 1;
  }

  return groupDiffOpsIntoSegments(rawOps);
}

function computeHumanDiffFromUnifiedPatch(
  unifiedDiff: string,
): HumanDiffSegment[] {
  const lines = unifiedDiff.replace(/\r\n/g, "\n").split("\n");
  const rawOps: { readonly op: "eq" | "del" | "add"; readonly line: string }[] =
    [];

  for (const line of lines) {
    // Strip ALL git/patch metadata headers so non-technical users never see @@ or +++/---
    if (
      line.startsWith("diff --git") ||
      line.startsWith("index ") ||
      line.startsWith("---") ||
      line.startsWith("+++") ||
      line.startsWith("@@") ||
      line.startsWith("\\ No newline")
    ) {
      continue;
    }
    if (line.startsWith("+")) {
      rawOps.push({ op: "add", line: line.slice(1) });
    } else if (line.startsWith("-")) {
      rawOps.push({ op: "del", line: line.slice(1) });
    } else if (line.startsWith(" ")) {
      rawOps.push({ op: "eq", line: line.slice(1) });
    } else if (line.trim().length > 0) {
      rawOps.push({ op: "eq", line });
    }
  }

  return groupDiffOpsIntoSegments(rawOps);
}

function groupDiffOpsIntoSegments(
  rawOps: readonly {
    readonly op: "eq" | "del" | "add";
    readonly line: string;
  }[],
): HumanDiffSegment[] {
  const segments: HumanDiffSegment[] = [];
  let cursor = 0;

  while (cursor < rawOps.length) {
    const current = rawOps[cursor];
    if (!current) break;

    if (current.op === "eq") {
      const unchanged: string[] = [];
      while (cursor < rawOps.length && rawOps[cursor]?.op === "eq") {
        const line = rawOps[cursor]?.line ?? "";
        unchanged.push(line);
        cursor += 1;
      }
      if (unchanged.some((l) => l.trim().length > 0)) {
        segments.push({ kind: "unchanged", lines: unchanged });
      }
      continue;
    }

    const removed: string[] = [];
    const added: string[] = [];
    while (cursor < rawOps.length && rawOps[cursor]?.op !== "eq") {
      const item = rawOps[cursor];
      if (item?.op === "del") {
        removed.push(item.line);
      } else if (item?.op === "add") {
        added.push(item.line);
      }
      cursor += 1;
    }
    if (removed.length > 0 || added.length > 0) {
      segments.push({
        kind: "changed",
        removedLines: removed,
        addedLines: added,
      });
    }
  }

  return segments;
}

// ─── Safe Scoped HTML / SVG Design Mode Parser ──────────────────────────────

const ALLOWED_CSS_PROPS = new Set<string>([
  "background",
  "background-color",
  "color",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-decoration",
  "text-transform",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-radius",
  "border-color",
  "border-width",
  "border-style",
  "box-shadow",
  "display",
  "flex",
  "flex-direction",
  "flex-wrap",
  "align-items",
  "justify-content",
  "gap",
  "grid-template-columns",
  "width",
  "max-width",
  "min-width",
  "height",
  "min-height",
  "opacity",
]);

function cssPropToCamelCase(prop: string): string {
  return prop.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

const DANGEROUS_CSS_VALUE_RE =
  /url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:|@import|-moz-binding|behavior\s*:/i;

function stripControlChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) out += input[i] ?? "";
  }
  return out;
}

function decodeCssEscapes(raw: string): string {
  const withoutCommentsAndControls = stripControlChars(
    raw.replace(/\/\*[\s\S]*?\*\//g, ""),
  );
  return withoutCommentsAndControls
    .replace(/\\([0-9a-fA-F]{1,6})[\t\n\f\r ]?/g, (_, hex: string) => {
      const codePoint = Number.parseInt(hex, 16);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff) {
        return "";
      }
      try {
        return String.fromCodePoint(codePoint);
      } catch {
        return "";
      }
    })
    .replace(/\\(.)/g, "$1");
}

function hasDangerousCssValue(raw: string): boolean {
  if (/\\/.test(raw)) return true;
  const decoded = decodeCssEscapes(raw);
  return DANGEROUS_CSS_VALUE_RE.test(raw) || DANGEROUS_CSS_VALUE_RE.test(decoded);
}

function parseSafeStyleDeclarations(rawCss: string): Record<string, string> {
  const result: Record<string, string> = {};
  const declarations = rawCss.split(";");
  for (const decl of declarations) {
    const colonIdx = decl.indexOf(":");
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    let val = decl.slice(colonIdx + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop) || val.length === 0) continue;
    // Block CSS backslash escapes (e.g. \75 rl(...)) and strip external resource / script expressions
    if (hasDangerousCssValue(val)) continue;
    val = decodeCssEscapes(val).replace(/!important/gi, "").trim();
    val = val.replace(/\b100vh\b/g, "auto").replace(/\b100vw\b/g, "100%");
    if (val.length > 0 && !hasDangerousCssValue(val)) {
      result[cssPropToCamelCase(prop)] = val;
    }
  }
  return result;
}

interface ScopedCssRule {
  readonly selectorPart: string;
  readonly style: Record<string, string>;
}

function extractScopedCssRules(styleText: string): ScopedCssRule[] {
  const rules: ScopedCssRule[] = [];
  const cleaned = styleText.replace(/\/\*[\s\S]*?\*\//g, "");
  const blockRegex = /([^{}@]+)\{([^{}]+)\}/g;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(cleaned)) !== null) {
    const rawSelectors = (match[1] ?? "").split(",");
    const styleObj = parseSafeStyleDeclarations(match[2] ?? "");
    if (Object.keys(styleObj).length === 0) continue;

    for (const rawSel of rawSelectors) {
      const trimmed = rawSel.trim();
      if (!trimmed || trimmed.includes(":")) continue;
      const parts = trimmed.split(/\s+/);
      const lastPart = parts[parts.length - 1] ?? "";
      if (lastPart) {
        rules.push({ selectorPart: lastPart, style: styleObj });
      }
    }
  }
  return rules;
}

function matchesSimpleSelector(el: Element, selectorPart: string): boolean {
  const tag = el.tagName.toLowerCase();
  if (selectorPart === tag) return true;
  if (selectorPart === "body" && tag === "body") return true;
  if (selectorPart.startsWith("#")) {
    return el.id === selectorPart.slice(1);
  }
  if (selectorPart.startsWith(".")) {
    return el.classList.contains(selectorPart.slice(1));
  }
  const dotIdx = selectorPart.indexOf(".");
  if (dotIdx > 0) {
    const reqTag = selectorPart.slice(0, dotIdx).toLowerCase();
    const reqClass = selectorPart.slice(dotIdx + 1);
    return tag === reqTag && el.classList.contains(reqClass);
  }
  return false;
}

function buildElementCssSelector(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) {
    return `${tag}#${el.id}`;
  }
  const firstClass = Array.from(el.classList).find((c) => c.trim().length > 0);
  if (firstClass) {
    return `${tag}.${firstClass}`;
  }
  const parent = el.parentElement;
  if (parent) {
    const sameTagSiblings = Array.from(parent.children).filter(
      (sib) => sib.tagName === el.tagName,
    );
    if (sameTagSiblings.length > 1) {
      const idx = sameTagSiblings.indexOf(el) + 1;
      return `${tag}:nth-of-type(${String(idx)})`;
    }
  }
  return tag;
}

function friendlyTagLabelZh(tag: string): string {
  switch (tag) {
    case "button":
      return "按钮";
    case "a":
      return "链接";
    case "h1":
      return "主标题 H1";
    case "h2":
      return "副标题 H2";
    case "h3":
    case "h4":
      return "小标题";
    case "p":
      return "正文段落";
    case "li":
      return "列表项";
    case "input":
    case "textarea":
    case "select":
      return "表单控件";
    case "header":
      return "顶部栏";
    case "nav":
      return "导航栏";
    case "footer":
      return "底部栏";
    case "section":
    case "article":
      return "内容区块";
    case "svg":
      return "矢量图形 SVG";
    case "rect":
    case "circle":
    case "path":
    case "polygon":
      return "图形元素";
    case "text":
      return "图形文字";
    case "th":
    case "td":
      return "表格单元格";
    default:
      return "页面元素";
  }
}

function summarizeElementForAnnotation(
  el: Element,
  computedInline: Record<string, string>,
  selector: string,
): { readonly label: string; readonly excerpt: string } {
  const tag = el.tagName.toLowerCase();
  const tagZh = friendlyTagLabelZh(tag);
  const rawText = (
    el.getAttribute("placeholder") ||
    el.getAttribute("aria-label") ||
    el.textContent ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim();

  const styleBits: string[] = [];
  const bg =
    computedInline["backgroundColor"] ??
    computedInline["background"] ??
    el.getAttribute("fill");
  const fg = computedInline["color"] ?? el.getAttribute("stroke");
  const fs = computedInline["fontSize"];
  if (bg) styleBits.push(`背景 ${bg}`);
  if (fg) styleBits.push(`颜色 ${fg}`);
  if (fs) styleBits.push(`字号 ${fs}`);

  const snippet = rawText ? `「${truncateSnippet(rawText, 42)}」` : "";
  const styleSuffix =
    styleBits.length > 0 ? `（${styleBits.slice(0, 2).join("，")}）` : "";
  const label = `${tagZh} <${selector}>`;
  const excerpt =
    `${label} ${snippet}${styleSuffix}`.trim() || `${tagZh} ${selector}`;

  return { label, excerpt };
}

function isInteractiveDesignElement(
  el: Element,
  mergedStyle: Record<string, string>,
): boolean {
  const tag = el.tagName.toLowerCase();
  if (
    tag === "button" ||
    tag === "a" ||
    tag === "h1" ||
    tag === "h2" ||
    tag === "h3" ||
    tag === "h4" ||
    tag === "p" ||
    tag === "li" ||
    tag === "input" ||
    tag === "select" ||
    tag === "textarea" ||
    tag === "th" ||
    tag === "td" ||
    tag === "header" ||
    tag === "nav" ||
    tag === "section" ||
    tag === "article" ||
    tag === "footer" ||
    tag === "svg" ||
    tag === "text" ||
    tag === "rect" ||
    tag === "circle" ||
    tag === "path"
  ) {
    return true;
  }
  if (tag === "span" || tag === "div" || tag === "label") {
    const hasOwnVisualBox = Boolean(
      el.id ||
        el.classList.length > 0 ||
        mergedStyle["background"] ||
        mergedStyle["backgroundColor"] ||
        mergedStyle["border"],
    );
    return hasOwnVisualBox;
  }
  return false;
}

// ─── Interactive Table Grid Subcomponent (Mode B & Markdown Tables) ─────────

interface InteractiveTableGridProps {
  readonly table: ParsedTableData;
  readonly activeSelectionKey: string | null;
  readonly pinnedSelectors: ReadonlySet<string>;
  readonly onSelectTableTarget: (
    target: DraftTarget,
    selectionKey: string,
  ) => void;
}

function InteractiveTableGrid({
  table,
  activeSelectionKey,
  pinnedSelectors,
  onSelectTableTarget,
}: InteractiveTableGridProps) {
  const [hoveredCol, setHoveredCol] = useState<number | null>(null);
  const [hoveredRow, setHoveredRow] = useState<number | null>(null);

  const handleClickColumn = (colIdx: number): void => {
    const headerName = table.headers[colIdx] ?? `列 ${String(colIdx + 1)}`;
    const samples = table.rows
      .slice(0, 3)
      .map((r) => r[colIdx] ?? "")
      .filter((v) => v.length > 0);
    const sampleText =
      samples.length > 0 ? `（示例：${samples.join("、")}）` : "";
    const selector = `col:${String(colIdx + 1)}`;
    onSelectTableTarget(
      {
        anchor_kind: "table_cells",
        label: `表格列「${headerName}」`,
        excerpt: `表头列「${headerName}」${sampleText}`,
        ...(table.headerLine !== undefined
          ? { line_start: table.headerLine, line_end: table.headerLine }
          : {}),
        selector,
      },
      selector,
    );
  };

  const handleClickRow = (rowIdx: number): void => {
    const rowCells = table.rows[rowIdx] ?? [];
    const pairs = table.headers
      .slice(0, 4)
      .map((h, cIdx) => `${h}: ${rowCells[cIdx] ?? "-"}`)
      .join(" | ");
    const lineNo = table.rowLines?.[rowIdx];
    const selector = `row:${String(rowIdx + 1)}`;
    onSelectTableTarget(
      {
        anchor_kind: "table_cells",
        label: `第 ${String(rowIdx + 1)} 行`,
        excerpt: `第 ${String(rowIdx + 1)} 行（${truncateSnippet(pairs, 72)}）`,
        ...(lineNo !== undefined ? { line_start: lineNo, line_end: lineNo } : {}),
        selector,
      },
      selector,
    );
  };

  return (
    <div
      data-testid="viewer-table-grid"
      style={{
        borderRadius: 12,
        border: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          padding: "7px 11px",
          background: "var(--bg-elevated)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          fontSize: "11.5px",
          color: "var(--text-secondary)",
        }}
      >
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontWeight: 600 }}>
          <Table2 size={13} color="var(--accent-sky)" />
          <span>点击任意「表头列」或「数据行」可直接提修改要求</span>
        </span>
        <span style={{ color: "var(--text-muted)", whiteSpace: "nowrap" }}>
          {String(table.rows.length)} 行 × {String(table.headers.length)} 列
        </span>
      </div>

      <div className="bc-viewer-table-wrap" style={{ overflowX: "auto" }}>
        <table
          className="bc-viewer-table"
          style={{
            width: "100%",
            borderCollapse: "collapse",
            fontSize: "12.5px",
            textAlign: "left",
          }}
        >
          <thead>
            <tr>
              <th
                style={{
                  width: 38,
                  padding: "8px 6px",
                  textAlign: "center",
                  color: "var(--text-muted)",
                  fontWeight: 600,
                  fontSize: "11px",
                  background: "var(--bg-elevated)",
                  borderBottom: "1px solid var(--border-strong)",
                }}
              >
                #
              </th>
              {table.headers.map((header, colIdx) => {
                const colKey = `col:${String(colIdx + 1)}`;
                const isSelected = activeSelectionKey === colKey;
                const isPinned = pinnedSelectors.has(colKey);
                const isHighlighted = isSelected || hoveredCol === colIdx;
                return (
                  <th
                    key={`th_${String(colIdx)}`}
                    data-testid={`table-col-header-${String(colIdx)}`}
                    onMouseEnter={() => setHoveredCol(colIdx)}
                    onMouseLeave={() => setHoveredCol(null)}
                    onClick={() => handleClickColumn(colIdx)}
                    title={`点击批注「${header}」这一列`}
                    style={{
                      padding: "8px 10px",
                      fontWeight: 700,
                      cursor: "pointer",
                      whiteSpace: "normal",
                      minWidth: 96,
                      overflowWrap: "break-word",
                      wordBreak: "normal",
                      borderBottom: isSelected
                        ? "2px solid var(--accent-blue)"
                        : "1px solid var(--border-strong)",
                      borderLeft: "1px solid var(--border-subtle)",
                      background: isSelected
                        ? "var(--bg-active)"
                        : isHighlighted
                          ? "var(--bg-hover)"
                          : "var(--bg-elevated)",
                      color: isSelected
                        ? "var(--accent-sky)"
                        : "var(--text-primary)",
                      transition: "background 120ms ease",
                    }}
                  >
                    <span
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        flexWrap: "wrap",
                      }}
                    >
                      <span>{renderFormattedInline(header)}</span>
                      <span
                        style={{
                          fontSize: "10.5px",
                          fontWeight: 600,
                          color: isPinned
                            ? "var(--accent-amber)"
                            : "var(--accent-sky)",
                          opacity: isHighlighted || isPinned ? 1 : 0.65,
                        }}
                      >
                        {isPinned ? "📌" : "💬"}
                      </span>
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 ? (
              <tr>
                <td
                  colSpan={table.headers.length + 1}
                  style={{
                    padding: "14px 12px",
                    textAlign: "center",
                    color: "var(--text-muted)",
                  }}
                >
                  暂无数据行，可点击上方表头补充列或数据。
                </td>
              </tr>
            ) : (
              table.rows.map((row, rowIdx) => {
                const rowKey = `row:${String(rowIdx + 1)}`;
                const isRowSelected = activeSelectionKey === rowKey;
                const isRowPinned = pinnedSelectors.has(rowKey);
                const isRowHovered = hoveredRow === rowIdx;
                return (
                  <tr
                    key={`tr_${String(rowIdx)}`}
                    data-testid={`table-row-${String(rowIdx)}`}
                    onMouseEnter={() => setHoveredRow(rowIdx)}
                    onMouseLeave={() => setHoveredRow(null)}
                    onClick={() => handleClickRow(rowIdx)}
                    title={`点击批注第 ${String(rowIdx + 1)} 行`}
                    style={{
                      cursor: "pointer",
                      background: isRowSelected
                        ? "var(--bg-active)"
                        : isRowHovered
                          ? "var(--bg-hover)"
                          : "transparent",
                      transition: "background 100ms ease",
                    }}
                  >
                    <td
                      style={{
                        padding: "7px 6px",
                        textAlign: "center",
                        fontSize: "11px",
                        fontWeight: 600,
                        color: isRowPinned
                          ? "var(--accent-amber)"
                          : "var(--text-muted)",
                        borderBottom: "1px solid var(--border-subtle)",
                      }}
                    >
                      {isRowPinned ? "📌" : String(rowIdx + 1)}
                    </td>
                    {table.headers.map((_, colIdx) => {
                      const colKey = `col:${String(colIdx + 1)}`;
                      const isColActive =
                        activeSelectionKey === colKey || hoveredCol === colIdx;
                      return (
                        <td
                          key={`td_${String(rowIdx)}_${String(colIdx)}`}
                          style={{
                            padding: "7px 10px",
                            minWidth: 96,
                            overflowWrap: "break-word",
                            wordBreak: "normal",
                            borderBottom: "1px solid var(--border-subtle)",
                            borderLeft: "1px solid var(--border-subtle)",
                            background: isColActive
                              ? "rgba(56, 189, 248, 0.08)"
                              : undefined,
                            color: "var(--text-primary)",
                          }}
                        >
                          {renderFormattedInline(row[colIdx] ?? "")}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Safe HTML / SVG Design Mode Subcomponent (Mode C) ──────────────────────

interface HtmlDesignModeSurfaceProps {
  readonly content: string;
  readonly filename: string;
  readonly activeSelector: string | null;
  readonly pinnedSelectors: ReadonlySet<string>;
  readonly onSelectElement: (target: DraftTarget) => void;
}

function HtmlDesignModeSurface({
  content,
  filename,
  activeSelector,
  pinnedSelectors,
  onSelectElement,
}: HtmlDesignModeSurfaceProps) {
  const [designModeEnabled, setDesignModeEnabled] = useState(true);
  const [hoveredSelector, setHoveredSelector] = useState<string | null>(null);

  const parsedTree = useMemo(() => {
    if (typeof DOMParser === "undefined") {
      return null;
    }
    const parser = new DOMParser();
    const doc = parser.parseFromString(content, "text/html");
    const styleBlocks = Array.from(doc.querySelectorAll("style"))
      .map((s) => s.textContent ?? "")
      .join("\n");
    const scopedRules = extractScopedCssRules(styleBlocks);
    return { doc, scopedRules };
  }, [content]);

  const renderedPreview = useMemo(() => {
    if (!parsedTree) {
      // Pure-TS SSR fallback when DOMParser is absent (e.g. Node SSR tests)
      const fallbackTargets: DraftTarget[] = [];
      const tagRegex =
        /<(button|h1|h2|h3|p|a|section|svg|text|rect|circle)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
      let m: RegExpExecArray | null;
      let idx = 0;
      while ((m = tagRegex.exec(content)) !== null && idx < 12) {
        const tag = (m[1] ?? "div").toLowerCase();
        const attrs = m[2] ?? "";
        const inner = (m[3] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const idMatch = /\bid=["']([^"']+)["']/i.exec(attrs);
        const clsMatch = /\bclass=["']([^"'\s]+)/i.exec(attrs);
        const selector = idMatch?.[1]
          ? `${tag}#${idMatch[1]}`
          : clsMatch?.[1]
            ? `${tag}.${clsMatch[1]}`
            : `${tag}:nth-of-type(${String(idx + 1)})`;
        const tagZh = friendlyTagLabelZh(tag);
        const label = `${tagZh} <${selector}>`;
        const excerpt = inner
          ? `${label} 「${truncateSnippet(inner, 42)}」`
          : label;
        fallbackTargets.push({
          anchor_kind: "dom_element",
          label,
          excerpt,
          selector,
        });
        idx += 1;
      }
      return {
        node: (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {fallbackTargets.length > 0 ? (
              fallbackTargets.map((item, fIdx) => (
                <button
                  key={item.selector ?? `fb_${String(fIdx)}`}
                  type="button"
                  data-testid={`design-element-${String(fIdx)}`}
                  data-selector={item.selector}
                  onClick={() => {
                    if (!designModeEnabled) return;
                    onSelectElement(item);
                  }}
                  style={{
                    textAlign: "left",
                    padding: "8px 10px",
                    borderRadius: 8,
                    border: "1px solid #cbd5e1",
                    background: "#f8fafc",
                    color: "#0f172a",
                    cursor: designModeEnabled ? "pointer" : "default",
                  }}
                >
                  {item.excerpt}
                </button>
              ))
            ) : (
              <pre style={{ margin: 0, whiteSpace: "pre-wrap" }}>{content}</pre>
            )}
          </div>
        ),
        quickElements: fallbackTargets,
      };
    }

    const { doc, scopedRules } = parsedTree;
    let designCounter = 0;
    const quickElements: DraftTarget[] = [];
    const seenSelectors = new Set<string>();

    const computeMergedStyle = (el: Element): Record<string, string> => {
      const combined: Record<string, string> = {};
      for (const rule of scopedRules) {
        if (matchesSimpleSelector(el, rule.selectorPart)) {
          Object.assign(combined, rule.style);
        }
      }
      const inlineAttr = el.getAttribute("style");
      if (inlineAttr) {
        Object.assign(combined, parseSafeStyleDeclarations(inlineAttr));
      }
      return combined;
    };

    const renderDomNode = (node: ChildNode, keyPath: string): ReactNode => {
      if (node.nodeType === 3) {
        return node.textContent;
      }
      if (node.nodeType !== 1) {
        return null;
      }

      const el = node as Element;
      const tag = el.tagName.toLowerCase();

      // Strip scripts, embeds, external frames, style/meta/head tags
      if (
        tag === "script" ||
        tag === "style" ||
        tag === "meta" ||
        tag === "link" ||
        tag === "title" ||
        tag === "head" ||
        tag === "iframe" ||
        tag === "object" ||
        tag === "embed"
      ) {
        return null;
      }

      const mergedStyle = computeMergedStyle(el);
      const selectable = isInteractiveDesignElement(el, mergedStyle);
      const selector = selectable ? buildElementCssSelector(el) : "";
      let uniqueSelector = selector;
      if (selectable && seenSelectors.has(uniqueSelector)) {
        uniqueSelector = `${selector}[${String(designCounter + 1)}]`;
      }
      if (selectable) {
        seenSelectors.add(uniqueSelector);
      }

      const currentDesignIdx = selectable ? designCounter++ : -1;
      let targetMeta: DraftTarget | null = null;
      if (selectable) {
        const summary = summarizeElementForAnnotation(
          el,
          mergedStyle,
          uniqueSelector,
        );
        targetMeta = {
          anchor_kind: "dom_element",
          label: summary.label,
          excerpt: summary.excerpt,
          selector: uniqueSelector,
        };
        if (quickElements.length < 10) {
          quickElements.push(targetMeta);
        }
      }

      const isSelected =
        selectable && activeSelector !== null && activeSelector === uniqueSelector;
      const isHovered =
        designModeEnabled &&
        selectable &&
        hoveredSelector !== null &&
        hoveredSelector === uniqueSelector;
      const isPinned = selectable && pinnedSelectors.has(uniqueSelector);

      const handleDesignClick = (e: ReactMouseEvent): void => {
        if (!designModeEnabled || !targetMeta) return;
        e.preventDefault();
        e.stopPropagation();
        onSelectElement(targetMeta);
      };

      const handleMouseOver = (e: ReactMouseEvent): void => {
        if (!designModeEnabled || !selectable) return;
        e.stopPropagation();
        setHoveredSelector(uniqueSelector);
      };

      const handleMouseOut = (e: ReactMouseEvent): void => {
        if (!designModeEnabled || !selectable) return;
        e.stopPropagation();
        setHoveredSelector((prev) => (prev === uniqueSelector ? null : prev));
      };

      const childNodes = Array.from(el.childNodes).map((child, idx) =>
        renderDomNode(child, `${keyPath}_${String(idx)}`),
      );

      // SVG elements need SVG tag preservation
      const isSvgNamespace =
        tag === "svg" ||
        tag === "g" ||
        tag === "rect" ||
        tag === "circle" ||
        tag === "ellipse" ||
        tag === "line" ||
        tag === "polyline" ||
        tag === "polygon" ||
        tag === "path" ||
        tag === "text" ||
        tag === "defs" ||
        tag === "lineargradient" ||
        tag === "stop";

      if (isSvgNamespace) {
        const svgProps: Record<string, unknown> = {
          key: keyPath,
          ...(selectable
            ? {
                "data-testid": `design-element-${String(currentDesignIdx)}`,
                "data-selector": uniqueSelector,
                onClick: handleDesignClick,
                onMouseOver: handleMouseOver,
                onMouseOut: handleMouseOut,
              }
            : {}),
          style: {
            ...(mergedStyle as CSSProperties),
            ...(designModeEnabled && selectable ? { cursor: "pointer" } : {}),
            ...(tag === "svg"
              ? {
                  maxWidth: "100%",
                  height: "auto",
                  outline: isSelected
                    ? "2px solid var(--accent-blue)"
                    : isHovered
                      ? "2px dashed var(--accent-sky)"
                      : undefined,
                  borderRadius: 8,
                }
              : {}),
          },
        };

        const safeSvgAttrs = [
          "viewBox",
          "width",
          "height",
          "x",
          "y",
          "rx",
          "ry",
          "cx",
          "cy",
          "r",
          "x1",
          "y1",
          "x2",
          "y2",
          "d",
          "points",
          "fill",
          "stroke",
          "stroke-width",
          "opacity",
          "text-anchor",
          "font-size",
          "font-weight",
          "transform",
        ];
        for (const attr of safeSvgAttrs) {
          const val = el.getAttribute(attr);
          if (val !== null && !hasDangerousCssValue(val)) {
            const reactAttr =
              attr === "stroke-width"
                ? "strokeWidth"
                : attr === "text-anchor"
                  ? "textAnchor"
                  : attr === "font-size"
                    ? "fontSize"
                    : attr === "font-weight"
                      ? "fontWeight"
                      : attr;
            svgProps[reactAttr] = val;
          }
        }

        if (tag === "svg") return <svg {...svgProps}>{childNodes}</svg>;
        if (tag === "g") return <g {...svgProps}>{childNodes}</g>;
        if (tag === "rect") return <rect {...svgProps} />;
        if (tag === "circle") return <circle {...svgProps} />;
        if (tag === "ellipse") return <ellipse {...svgProps} />;
        if (tag === "line") return <line {...svgProps} />;
        if (tag === "polyline") return <polyline {...svgProps} />;
        if (tag === "polygon") return <polygon {...svgProps} />;
        if (tag === "path") return <path {...svgProps} />;
        if (tag === "text") return <text {...svgProps}>{childNodes}</text>;
        return null;
      }

      if (tag === "br") return <br key={keyPath} />;
      if (tag === "hr") {
        return (
          <hr
            key={keyPath}
            style={{
              border: "none",
              borderTop: "1px solid rgba(148, 163, 184, 0.28)",
              margin: "10px 0",
            }}
          />
        );
      }

      const designOutlineStyle: CSSProperties =
        designModeEnabled && selectable
          ? {
              cursor: "pointer",
              outline: isSelected
                ? "2px solid #3b82f6"
                : isPinned
                  ? "2px solid #f59e0b"
                  : isHovered
                    ? "1.5px dashed #38bdf8"
                    : undefined,
              outlineOffset: 2,
              transition: "outline 100ms ease, box-shadow 100ms ease",
              ...(isSelected
                ? { boxShadow: "0 0 0 4px rgba(59, 130, 246, 0.16)" }
                : {}),
            }
          : {};

      const combinedCss: CSSProperties = {
        ...(mergedStyle as CSSProperties),
        ...designOutlineStyle,
      };

      const interactiveProps = selectable
        ? {
            "data-testid": `design-element-${String(currentDesignIdx)}`,
            "data-selector": uniqueSelector,
            title: designModeEnabled
              ? `💬 改这个元素（${targetMeta?.label ?? uniqueSelector}）`
              : undefined,
            onClick: handleDesignClick,
            onMouseOver: handleMouseOver,
            onMouseOut: handleMouseOut,
          }
        : {};

      if (tag === "img") {
        const alt = el.getAttribute("alt") || "图片占位";
        return (
          <div
            key={keyPath}
            {...interactiveProps}
            style={{
              padding: "14px 12px",
              borderRadius: 10,
              border: "1px dashed rgba(148, 163, 184, 0.45)",
              background: "rgba(148, 163, 184, 0.1)",
              fontSize: "12px",
              color: "#475569",
              textAlign: "center",
              ...combinedCss,
            }}
          >
            🖼️ 图片占位：{alt}
          </div>
        );
      }

      if (tag === "input") {
        const placeholder = el.getAttribute("placeholder") ?? "";
        const defaultVal = el.getAttribute("value") ?? "";
        return (
          <input
            key={keyPath}
            type="text"
            readOnly
            value={defaultVal}
            placeholder={placeholder}
            {...interactiveProps}
            style={{
              padding: "7px 10px",
              borderRadius: 8,
              border: "1px solid #cbd5e1",
              fontSize: "13px",
              ...combinedCss,
            }}
          />
        );
      }

      if (tag === "textarea") {
        const placeholder = el.getAttribute("placeholder") ?? "";
        return (
          <textarea
            key={keyPath}
            readOnly
            rows={2}
            placeholder={placeholder}
            defaultValue={el.textContent ?? ""}
            {...interactiveProps}
            style={{
              padding: "7px 10px",
              borderRadius: 8,
              border: "1px solid #cbd5e1",
              fontSize: "13px",
              width: "100%",
              ...combinedCss,
            }}
          />
        );
      }

      if (tag === "button") {
        return (
          <button
            key={keyPath}
            type="button"
            {...interactiveProps}
            style={{
              padding: "8px 14px",
              borderRadius: 8,
              border: "1px solid rgba(59, 130, 246, 0.35)",
              background: "#2563eb",
              color: "#ffffff",
              fontWeight: 600,
              fontSize: "13px",
              ...combinedCss,
            }}
          >
            {childNodes}
          </button>
        );
      }

      if (tag === "a") {
        return (
          <span
            key={keyPath}
            role="link"
            tabIndex={0}
            {...interactiveProps}
            style={{
              color: "#2563eb",
              textDecoration: "underline",
              display: "inline-block",
              ...combinedCss,
            }}
          >
            {childNodes}
          </span>
        );
      }

      if (tag === "h1") return <h1 key={keyPath} {...interactiveProps} style={{ fontSize: "20px", margin: "6px 0", ...combinedCss }}>{childNodes}</h1>;
      if (tag === "h2") return <h2 key={keyPath} {...interactiveProps} style={{ fontSize: "17px", margin: "6px 0", ...combinedCss }}>{childNodes}</h2>;
      if (tag === "h3") return <h3 key={keyPath} {...interactiveProps} style={{ fontSize: "15px", margin: "5px 0", ...combinedCss }}>{childNodes}</h3>;
      if (tag === "h4" || tag === "h5" || tag === "h6") {
        return <h4 key={keyPath} {...interactiveProps} style={{ fontSize: "14px", margin: "4px 0", ...combinedCss }}>{childNodes}</h4>;
      }
      if (tag === "p") return <p key={keyPath} {...interactiveProps} style={{ margin: "6px 0", lineHeight: 1.6, ...combinedCss }}>{childNodes}</p>;
      if (tag === "ul") return <ul key={keyPath} {...interactiveProps} style={{ paddingLeft: 20, margin: "6px 0", ...combinedCss }}>{childNodes}</ul>;
      if (tag === "ol") return <ol key={keyPath} {...interactiveProps} style={{ paddingLeft: 20, margin: "6px 0", ...combinedCss }}>{childNodes}</ol>;
      if (tag === "li") return <li key={keyPath} {...interactiveProps} style={{ margin: "3px 0", ...combinedCss }}>{childNodes}</li>;
      if (tag === "strong" || tag === "b") return <strong key={keyPath} {...interactiveProps} style={combinedCss}>{childNodes}</strong>;
      if (tag === "em" || tag === "i") return <em key={keyPath} {...interactiveProps} style={combinedCss}>{childNodes}</em>;
      if (tag === "small") return <small key={keyPath} {...interactiveProps} style={combinedCss}>{childNodes}</small>;
      if (tag === "span" || tag === "label") return <span key={keyPath} {...interactiveProps} style={combinedCss}>{childNodes}</span>;
      if (tag === "table") return <table key={keyPath} {...interactiveProps} style={{ width: "100%", borderCollapse: "collapse", ...combinedCss }}>{childNodes}</table>;
      if (tag === "thead") return <thead key={keyPath}>{childNodes}</thead>;
      if (tag === "tbody") return <tbody key={keyPath}>{childNodes}</tbody>;
      if (tag === "tr") return <tr key={keyPath}>{childNodes}</tr>;
      if (tag === "th") return <th key={keyPath} {...interactiveProps} style={{ padding: "6px 8px", borderBottom: "1px solid #cbd5e1", ...combinedCss }}>{childNodes}</th>;
      if (tag === "td") return <td key={keyPath} {...interactiveProps} style={{ padding: "6px 8px", borderBottom: "1px solid #e2e8f0", ...combinedCss }}>{childNodes}</td>;

      return (
        <div key={keyPath} {...interactiveProps} style={combinedCss}>
          {childNodes}
        </div>
      );
    };

    const bodyStyle = computeMergedStyle(doc.body);
    const bodyChildren = Array.from(doc.body.childNodes).map((n, idx) =>
      renderDomNode(n, `root_${String(idx)}`),
    );

    return {
      node: (
        <div
          style={{
            padding: 14,
            borderRadius: 10,
            background: "#ffffff",
            color: "#0f172a",
            fontSize: "13.5px",
            lineHeight: 1.55,
            overflowX: "auto",
            ...(bodyStyle as CSSProperties),
          }}
        >
          {bodyChildren}
        </div>
      ),
      quickElements,
    };
  }, [
    parsedTree,
    content,
    activeSelector,
    hoveredSelector,
    designModeEnabled,
    pinnedSelectors,
    onSelectElement,
  ]);

  return (
    <div
      data-testid="viewer-html-design-mode"
      style={{
        borderRadius: 12,
        border: "1px solid var(--border-subtle)",
        background: "var(--bg-surface)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Browser Mockup Toolbar + Design Mode Toggle */}
      <div
        style={{
          padding: "8px 11px",
          background: "var(--bg-elevated)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <div style={{ display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 }}>
          <span style={{ display: "inline-flex", gap: 4 }}>
            <span style={{ width: 8, height: 8, borderRadius: 99, background: "#f43f5e" }} />
            <span style={{ width: 8, height: 8, borderRadius: 99, background: "#f59e0b" }} />
            <span style={{ width: 8, height: 8, borderRadius: 99, background: "#10b981" }} />
          </span>
          <span
            style={{
              fontSize: "11.5px",
              color: "var(--text-muted)",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {filename}
          </span>
        </div>

        <button
          type="button"
          data-testid="toggle-html-design-mode-btn"
          className={`bc-btn sm ${designModeEnabled ? "primary" : ""}`}
          onClick={() => setDesignModeEnabled((prev) => !prev)}
          style={{
            borderRadius: 99,
            fontSize: "11.5px",
            padding: "4px 10px",
          }}
        >
          <MousePointerClick size={13} />
          <span>
            {designModeEnabled
              ? "👆 点选元素修改（已开启）"
              : "👆 点选元素修改（已关闭）"}
          </span>
        </button>
      </div>

      {designModeEnabled ? (
        <div
          style={{
            padding: "6px 11px",
            fontSize: "11.5px",
            color: "var(--accent-sky)",
            background: "var(--bg-active)",
            borderBottom: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span>✨ 直接点画面里的按钮、标题或卡片，即可打开「💬 改这个元素」</span>
          {hoveredSelector ? (
            <code
              style={{
                fontSize: "11px",
                padding: "1px 6px",
                borderRadius: 6,
                background: "var(--bg-surface)",
                color: "var(--text-primary)",
              }}
            >
              💬 改这个元素 · {hoveredSelector}
            </code>
          ) : null}
        </div>
      ) : null}

      {/* Scoped Live Preview Stage */}
      <div style={{ padding: 10, background: "var(--bg-stage)" }}>
        {renderedPreview.node}
      </div>

      {/* Quick Element Inspector Strip (Effortless for tiny SVG shapes or nested buttons) */}
      {designModeEnabled && renderedPreview.quickElements.length > 0 ? (
        <div
          style={{
            padding: "8px 11px",
            borderTop: "1px solid var(--border-subtle)",
            background: "var(--bg-elevated)",
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: 600 }}>
            快捷点选元素：
          </span>
          {renderedPreview.quickElements.slice(0, 6).map((item, idx) => {
            const isSel = activeSelector === item.selector;
            return (
              <button
                key={item.selector ?? `qe_${String(idx)}`}
                type="button"
                className={`bc-btn sm ${isSel ? "primary" : ""}`}
                style={{
                  padding: "3px 8px",
                  fontSize: "11px",
                  borderRadius: 99,
                }}
                onClick={() => onSelectElement(item)}
              >
                💬 改这个元素 · {truncateSnippet(item.label, 20)}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ─── Main Unified Component ─────────────────────────────────────────────────

export function ArtifactAnnotatableViewer({
  filename,
  language,
  content,
  previousContent,
  unifiedDiff,
  revisionNumber,
  busy = false,
  readOnly = false,
  onDraftPinsChange,
  onSubmitAnnotations,
}: ArtifactAnnotatableViewerProps) {
  const surfaceKind = useMemo(
    () => detectSurfaceKind(filename, language, content),
    [filename, language, content],
  );

  const hasPreviousContentDiff =
    typeof previousContent === "string" && previousContent !== content;
  const hasPatchFallbackDiff =
    previousContent == null &&
    (revisionNumber ?? 1) >= 2 &&
    typeof unifiedDiff === "string" &&
    unifiedDiff.trim().length > 0;
  const hasHumanChanges = hasPreviousContentDiff || hasPatchFallbackDiff;
  const displayRevision =
    revisionNumber !== undefined && revisionNumber >= 2 ? revisionNumber : 2;

  const [activeTab, setActiveTab] = useState<ActiveViewerTab>(() =>
    surfaceKind === "code" ? "source" : "preview",
  );
  const [sourceSubMode, setSourceSubMode] = useState<"lines" | "patch">(
    "lines",
  );
  const [copiedSource, setCopiedSource] = useState(false);

  // Selection & Popover State
  const viewerRootRef = useRef<HTMLDivElement | null>(null);
  const richSurfaceRef = useRef<HTMLDivElement | null>(null);
  const instructionInputRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const [hoveredBlockIdx, setHoveredBlockIdx] = useState<number | null>(null);
  const [selectionPill, setSelectionPill] =
    useState<SelectionFloatingState | null>(null);
  const [activeDraftTarget, setActiveDraftTarget] =
    useState<DraftTarget | null>(null);
  const [activeTargetKey, setActiveTargetKey] = useState<string | null>(null);
  const [instructionInput, setInstructionInput] = useState("");

  // Source line range click state
  const [selectedLineStart, setSelectedLineStart] = useState<number | null>(
    null,
  );

  // Queued Batch Annotations
  const [annotationsQueue, setAnnotationsQueue] = useState<
    readonly AnnotatableDraftPin[]
  >([]);
  const [batchSummaryNote, setBatchSummaryNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const pinIdCounterRef = useRef(1);

  // Collapsed context state in Human Diff view
  const [expandedDiffUnchanged, setExpandedDiffUnchanged] = useState<
    Readonly<Record<number, boolean>>
  >({});

  // Reset transient state when switching files or advancing revisions
  useEffect(() => {
    setActiveTab(surfaceKind === "code" ? "source" : "preview");
    setSelectionPill(null);
    setActiveDraftTarget(null);
    setActiveTargetKey(null);
    setInstructionInput("");
    setSelectedLineStart(null);
    setAnnotationsQueue([]);
    setBatchSummaryNote("");
    setExpandedDiffUnchanged({});
  }, [filename, revisionNumber, surfaceKind]);

  useEffect(() => {
    onDraftPinsChange?.(annotationsQueue);
  }, [annotationsQueue, onDraftPinsChange]);

  // Focus instruction input without scrolling viewport away from selected paragraph
  useEffect(() => {
    if (!activeDraftTarget) return;
    const handle = window.setTimeout(() => {
      instructionInputRef.current?.focus({ preventScroll: true });
    }, 20);
    return () => window.clearTimeout(handle);
  }, [activeDraftTarget]);

  // Listen to selection inside `viewer-mode-rich` (mouse drag, keyboard, or programmatic selectionchange)
  useEffect(() => {
    const syncTextSelection = (): void => {
      if (readOnly) {
        setSelectionPill(null);
        return;
      }
      const container = richSurfaceRef.current;
      const root = viewerRootRef.current;
      if (!container || !root) return;

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPill(null);
        return;
      }

      const selectedText = sel.toString().replace(/\s+/g, " ").trim();
      if (selectedText.length < 2) {
        setSelectionPill(null);
        return;
      }

      const range = sel.getRangeAt(0);
      const anchorNode = sel.anchorNode;
      const focusNode = sel.focusNode;
      const insideRich =
        (anchorNode !== null && container.contains(anchorNode)) ||
        (focusNode !== null && container.contains(focusNode)) ||
        container.contains(range.commonAncestorContainer);

      if (!insideRich) {
        setSelectionPill(null);
        return;
      }

      // Infer block line range if selection starts/ends inside a data-line-start block
      let lineStart: number | undefined;
      let lineEnd: number | undefined;
      const startEl =
        anchorNode instanceof Element ? anchorNode : anchorNode?.parentElement;
      const blockEl = startEl?.closest("[data-line-start]");
      if (blockEl) {
        const ls = Number(blockEl.getAttribute("data-line-start"));
        const le = Number(blockEl.getAttribute("data-line-end"));
        if (Number.isFinite(ls) && ls > 0) lineStart = ls;
        if (Number.isFinite(le) && le > 0) lineEnd = le;
      }

      const rect = range.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      const hasGeometry = rect.width > 0 || rect.height > 0;
      const rawTop = hasGeometry ? rect.top - rootRect.top - 38 : 44;
      const rawLeft = hasGeometry ? rect.left - rootRect.left : 16;
      const clampedTop = Math.max(8, rawTop);
      const maxLeft = Math.max(16, (rootRect.width || 340) - 148);
      const clampedLeft = Math.min(Math.max(12, rawLeft), maxLeft);

      setSelectionPill({
        text: selectedText,
        top: clampedTop,
        left: clampedLeft,
        ...(lineStart !== undefined ? { lineStart } : {}),
        ...(lineEnd !== undefined ? { lineEnd } : {}),
      });
    };

    document.addEventListener("selectionchange", syncTextSelection);
    return () => {
      document.removeEventListener("selectionchange", syncTextSelection);
    };
  }, [readOnly]);

  // Parsed structures
  const richBlocks = useMemo(
    () => parseRichDocumentBlocks(content),
    [content],
  );

  const standaloneTable = useMemo(
    () =>
      surfaceKind === "table"
        ? parseCsvOrTsvTable(content, filename, language)
        : null,
    [surfaceKind, content, filename, language],
  );

  const humanDiffSegments = useMemo(() => {
    if (!hasHumanChanges) return [];
    if (hasPreviousContentDiff && typeof previousContent === "string") {
      return computeHumanDiffFromContents(previousContent, content);
    }
    if (typeof unifiedDiff === "string" && unifiedDiff.trim().length > 0) {
      return computeHumanDiffFromUnifiedPatch(unifiedDiff);
    }
    return [];
  }, [
    hasHumanChanges,
    hasPreviousContentDiff,
    previousContent,
    content,
    unifiedDiff,
  ]);

  const sourceLines = useMemo(
    () => content.replace(/\r\n/g, "\n").split("\n"),
    [content],
  );

  const pinnedSelectors = useMemo(() => {
    const set = new Set<string>();
    for (const pin of annotationsQueue) {
      if (pin.selector) set.add(pin.selector);
    }
    return set;
  }, [annotationsQueue]);

  // ─── Actions ──────────────────────────────────────────────────────────────

  const openDraftPopover = (target: DraftTarget, targetKey: string): void => {
    if (readOnly) return;
    setActiveDraftTarget(target);
    setActiveTargetKey(targetKey);
    setInstructionInput("");
    setSelectionPill(null);
  };

  useEffect(() => {
    if (!readOnly) return;
    setActiveDraftTarget(null);
    setActiveTargetKey(null);
    setSelectionPill(null);
  }, [readOnly]);

  useEffect(() => {
    if (!activeDraftTarget) return;
    const onCaptureEscape = (ev: KeyboardEvent): void => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        setActiveDraftTarget(null);
        setActiveTargetKey(null);
      }
    };
    window.addEventListener("keydown", onCaptureEscape, true);
    return () => window.removeEventListener("keydown", onCaptureEscape, true);
  }, [activeDraftTarget]);

  const buildAnnotationObject = (
    target: DraftTarget,
    instructionText: string,
  ): AnnotatableDraftPin => {
    const idNum = pinIdCounterRef.current++;
    return {
      annotation_id: `ann_${String(idNum)}`,
      artifact_filename: filename,
      anchor_kind: target.anchor_kind,
      excerpt: target.excerpt,
      ...(target.line_start !== undefined
        ? { line_start: target.line_start }
        : {}),
      ...(target.line_end !== undefined ? { line_end: target.line_end } : {}),
      ...(target.selector !== undefined ? { selector: target.selector } : {}),
      instruction: instructionText.trim(),
      label: target.label,
    };
  };

  const toCleanInlineAnnotation = (
    pin: AnnotatableDraftPin,
  ): ArtifactInlineAnnotation => ({
    annotation_id: pin.annotation_id,
    artifact_filename: pin.artifact_filename,
    anchor_kind: pin.anchor_kind,
    excerpt: pin.excerpt,
    ...(pin.line_start !== undefined ? { line_start: pin.line_start } : {}),
    ...(pin.line_end !== undefined ? { line_end: pin.line_end } : {}),
    ...(pin.selector !== undefined ? { selector: pin.selector } : {}),
    instruction: pin.instruction,
  });

  const handleAddDraftPin = (): void => {
    if (!activeDraftTarget) return;
    const trimmed = instructionInput.trim();
    if (!trimmed || busy || submitting) return;

    const newPin = buildAnnotationObject(activeDraftTarget, trimmed);
    setAnnotationsQueue((prev) => [...prev, newPin]);
    setActiveDraftTarget(null);
    setActiveTargetKey(null);
    setInstructionInput("");
    window.getSelection()?.removeAllRanges();
  };

  const handleSubmitSingleNow = async (): Promise<void> => {
    if (!activeDraftTarget) return;
    const trimmed = instructionInput.trim();
    if (!trimmed || busy || submitting) return;

    const immediatePin = buildAnnotationObject(activeDraftTarget, trimmed);
    const payload = [
      ...annotationsQueue.map(toCleanInlineAnnotation),
      toCleanInlineAnnotation(immediatePin),
    ];
    const trimmedSummary = batchSummaryNote.trim();

    setSubmitting(true);
    try {
      await Promise.resolve(
        onSubmitAnnotations(
          payload,
          trimmedSummary.length > 0 ? trimmedSummary : undefined,
        ),
      );
      setAnnotationsQueue([]);
      setBatchSummaryNote("");
      setActiveDraftTarget(null);
      setActiveTargetKey(null);
      setInstructionInput("");
      window.getSelection()?.removeAllRanges();
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitBatchQueue = async (): Promise<void> => {
    if (annotationsQueue.length === 0 || busy || submitting) return;
    const payload = annotationsQueue.map(toCleanInlineAnnotation);
    const trimmedSummary = batchSummaryNote.trim();

    setSubmitting(true);
    try {
      await Promise.resolve(
        onSubmitAnnotations(
          payload,
          trimmedSummary.length > 0 ? trimmedSummary : undefined,
        ),
      );
      setAnnotationsQueue([]);
      setBatchSummaryNote("");
      setActiveDraftTarget(null);
      setActiveTargetKey(null);
      setInstructionInput("");
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemovePin = (annotationId: string): void => {
    setAnnotationsQueue((prev) =>
      prev.filter((item) => item.annotation_id !== annotationId),
    );
  };

  const handleSourceLineClick = (
    lineNumber: number,
    shiftKey: boolean,
  ): void => {
    const start =
      shiftKey && selectedLineStart !== null
        ? Math.min(selectedLineStart, lineNumber)
        : lineNumber;
    const end =
      shiftKey && selectedLineStart !== null
        ? Math.max(selectedLineStart, lineNumber)
        : lineNumber;

    setSelectedLineStart(lineNumber);
    const slice = sourceLines.slice(start - 1, end).join("\n");
    const label =
      start === end
        ? `第 ${String(start)} 行`
        : `第 ${String(start)}–${String(end)} 行`;

    openDraftPopover(
      {
        anchor_kind: "line_range",
        label,
        excerpt: slice.trim() || `(${label})`,
        line_start: start,
        line_end: end,
      },
      `line:${String(start)}-${String(end)}`,
    );
  };

  const handleCopySource = (): void => {
    const textToCopy =
      activeTab === "source" && sourceSubMode === "patch" && unifiedDiff
        ? unifiedDiff
        : content;
    void navigator.clipboard?.writeText(textToCopy).then(() => {
      setCopiedSource(true);
      window.setTimeout(() => setCopiedSource(false), 1500);
    });
  };

  const isBusy = Boolean(busy || submitting);

  const primaryTabLabel =
    surfaceKind === "table"
      ? "表格批注"
      : surfaceKind === "web"
        ? "网页预览"
        : "阅读与批注";

  const activeSuggestions = activeDraftTarget
    ? suggestionsForTarget(surfaceKind, activeDraftTarget.anchor_kind)
    : DOC_SUGGESTIONS;

  const changedBlocksCount = humanDiffSegments.filter(
    (s) => s.kind === "changed",
  ).length;

  return (
    <div
      ref={viewerRootRef}
      data-testid="artifact-annotatable-viewer"
      style={{
        position: "relative",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        width: "100%",
      }}
    >
      {/* ─── Top Mode Bar: refined segmented control ─────────────────────── */}
      <div className="bc-viewer-modebar">
        <div className="bc-segmented bc-viewer-segmented" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "preview"}
            data-testid="viewer-tab-preview"
            className={`bc-segmented-item ${activeTab === "preview" ? "active" : ""}`}
            onClick={() => setActiveTab("preview")}
          >
            {surfaceKind === "table" ? (
              <Table2 size={13} />
            ) : surfaceKind === "web" ? (
              <Globe size={13} />
            ) : (
              <FileText size={13} />
            )}
            <span>{primaryTabLabel}</span>
          </button>

          {hasHumanChanges ? (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "changes"}
              data-testid="viewer-mode-changes"
              className={`bc-segmented-item ${activeTab === "changes" ? "active" : ""}`}
              onClick={() =>
                setActiveTab((prev) =>
                  prev === "changes" ? "preview" : "changes",
                )
              }
              title={`查看 v${String(displayRevision)} 相比上一版的修改高亮`}
            >
              <Sparkles size={13} />
              <span>改动对比</span>
              {changedBlocksCount > 0 ? (
                <span className="bc-segmented-count">{String(changedBlocksCount)}</span>
              ) : null}
            </button>
          ) : null}

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "source"}
            data-testid="viewer-mode-source"
            className={`bc-segmented-item ${activeTab === "source" ? "active" : ""}`}
            onClick={() => setActiveTab("source")}
          >
            <Code2 size={13} />
            {surfaceKind === "code" ? <span>源码</span> : <span>Markdown 原文</span>}
          </button>
        </div>

        <button
          type="button"
          className="bc-viewer-copy-btn"
          onClick={handleCopySource}
          title="复制当前内容"
        >
          {copiedSource ? (
            <Check size={13} color="var(--accent-green)" />
          ) : (
            <Copy size={13} />
          )}
          <span>{copiedSource ? "已复制" : "复制"}</span>
        </button>
      </div>

      {/* ─── Floating Selection Trigger Pill (`💬 改选中这句`) ─────────────── */}
      {activeTab === "preview" && selectionPill ? (
        <button
          type="button"
          data-testid="selection-annotate-trigger"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={() => {
            openDraftPopover(
              {
                anchor_kind: "text_quote",
                label: "选中文字",
                excerpt: selectionPill.text,
                ...(selectionPill.lineStart !== undefined
                  ? { line_start: selectionPill.lineStart }
                  : {}),
                ...(selectionPill.lineEnd !== undefined
                  ? { line_end: selectionPill.lineEnd }
                  : {}),
              },
              `quote:${selectionPill.text.slice(0, 24)}`,
            );
          }}
          style={{
            position: "absolute",
            top: selectionPill.top,
            left: selectionPill.left,
            zIndex: 40,
            padding: "6px 12px",
            borderRadius: 99,
            border: "1px solid var(--bc-ink)",
            background: "var(--bc-ink)",
            color: "var(--bc-ink-fg)",
            fontSize: "12px",
            fontWeight: 600,
            boxShadow: "var(--shadow-popover)",
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
          }}
        >
          <span>💬 改选中这句</span>
        </button>
      ) : null}

      {/* ─── Mode A / B / C Primary Preview Tab ────────────────────────────── */}
      {activeTab === "preview" ? (
        surfaceKind === "table" && standaloneTable ? (
          <InteractiveTableGrid
            table={standaloneTable}
            activeSelectionKey={activeTargetKey}
            pinnedSelectors={pinnedSelectors}
            onSelectTableTarget={(target, key) => openDraftPopover(target, key)}
          />
        ) : surfaceKind === "web" ? (
          <HtmlDesignModeSurface
            content={content}
            filename={filename}
            activeSelector={
              activeDraftTarget?.anchor_kind === "dom_element"
                ? (activeDraftTarget.selector ?? null)
                : null
            }
            pinnedSelectors={pinnedSelectors}
            onSelectElement={(target) =>
              openDraftPopover(target, target.selector ?? target.label)
            }
          />
        ) : (
          /* Mode A: Warm Rich Document Reader + Selection & Per-Block Annotate */
          <div
            ref={richSurfaceRef}
            data-testid="viewer-mode-rich"
            className="bc-viewer-rich"
          >
            <div className="bc-viewer-rich-hint">
              <span>
                划选任意句子即可批注
                <span className="bc-desktop-hover-clause">；悬停段落可整段提修改</span>
              </span>
              <span>共 {String(richBlocks.length)} 段</span>
            </div>

            <div className="bc-viewer-rich-body">
              {richBlocks.length === 0 ? (
                <div
                  style={{
                    color: "var(--text-muted)",
                    fontSize: "12.5px",
                    padding: 8,
                  }}
                >
                  暂无正文内容。
                </div>
              ) : (
                richBlocks.map((block) => {
                  const blockKey = `block:${String(block.blockIndex)}`;
                  const isHovered = hoveredBlockIdx === block.blockIndex;
                  const isActive = activeTargetKey === blockKey;
                  const pinIndex = annotationsQueue.findIndex(
                    (p) =>
                      p.line_start === block.lineStart &&
                      p.line_end === block.lineEnd &&
                      p.anchor_kind === "text_quote",
                  );
                  const isPinned = pinIndex >= 0;

                  const triggerBlockAnnotation = (): void => {
                    const blockExcerpt =
                      block.kind === "code"
                        ? block.code
                        : block.kind === "table"
                          ? block.rawExcerpt
                          : block.text;
                    const kindLabel =
                      block.kind === "heading"
                        ? `标题「${truncateSnippet(block.text, 18)}」`
                        : block.kind === "list_item"
                          ? `要点 #${String(block.blockIndex + 1)}`
                          : block.kind === "table"
                            ? `表格段落 #${String(block.blockIndex + 1)}`
                            : `第 ${String(block.blockIndex + 1)} 段`;
                    openDraftPopover(
                      {
                        anchor_kind: "text_quote",
                        label: kindLabel,
                        excerpt: blockExcerpt,
                        line_start: block.lineStart,
                        line_end: block.lineEnd,
                      },
                      blockKey,
                    );
                  };

                  return (
                    <div
                      key={blockKey}
                      data-line-start={String(block.lineStart)}
                      data-line-end={String(block.lineEnd)}
                      onMouseEnter={() => setHoveredBlockIdx(block.blockIndex)}
                      onMouseLeave={() =>
                        setHoveredBlockIdx((prev) =>
                          prev === block.blockIndex ? null : prev,
                        )
                      }
                      className={`bc-rich-block ${isActive ? "active" : ""} ${
                        isPinned ? "pinned" : ""
                      } ${isHovered ? "hovered" : ""}`}
                      style={{
                        position: "relative",
                        padding: "6px 10px",
                        borderRadius: 8,
                        borderLeft: isActive
                          ? "2px solid var(--text-primary)"
                          : isPinned
                            ? "2px solid var(--accent-amber)"
                            : "2px solid transparent",
                        background: isActive
                          ? "var(--bg-hover)"
                          : isPinned
                            ? "rgba(245, 158, 11, 0.07)"
                            : "transparent",
                        transition: "background 120ms ease, border-color 120ms ease",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          {block.kind === "heading" ? (
                            <div
                              style={{
                                fontSize:
                                  block.level === 1
                                    ? "21px"
                                    : block.level === 2
                                      ? "17px"
                                      : "15px",
                                fontWeight: block.level === 1 ? 700 : 650,
                                letterSpacing: "-0.01em",
                                lineHeight: 1.4,
                                marginTop: block.level === 1 ? 2 : 8,
                                color: "var(--text-primary)",
                              }}
                            >
                              {renderFormattedInline(block.text)}
                            </div>
                          ) : block.kind === "list_item" ? (
                            (() => {
                              const taskMatch = /^\[([ xX])\]\s+([\s\S]*)$/.exec(
                                block.text,
                              );
                              const taskChecked =
                                taskMatch !== null &&
                                (taskMatch[1] ?? "").toLowerCase() === "x";
                              const displayItemText = taskMatch
                                ? (taskMatch[2] ?? "")
                                : block.text;
                              return (
                                <div
                                  style={{
                                    display: "flex",
                                    alignItems: "baseline",
                                    gap: 8,
                                    fontSize: "14.5px",
                                    lineHeight: 1.75,
                                    color: "var(--text-primary)",
                                  }}
                                >
                                  {taskMatch ? (
                                    <input
                                      type="checkbox"
                                      className="bc-md-task-checkbox"
                                      checked={taskChecked}
                                      readOnly
                                      tabIndex={-1}
                                      style={{ flexShrink: 0 }}
                                    />
                                  ) : (
                                    <span
                                      style={{
                                        color: "var(--text-muted)",
                                        fontWeight: 600,
                                        flexShrink: 0,
                                      }}
                                    >
                                      {block.marker}
                                    </span>
                                  )}
                                  <span
                                    className={
                                      taskChecked ? "bc-md-task-done" : undefined
                                    }
                                  >
                                    {renderFormattedInline(displayItemText)}
                                  </span>
                                </div>
                              );
                            })()
                          ) : block.kind === "blockquote" ? (
                            <blockquote
                              style={{
                                margin: 0,
                                paddingLeft: 10,
                                borderLeft: "2px solid var(--border-strong)",
                                color: "var(--text-secondary)",
                                fontSize: "14px",
                                lineHeight: 1.7,
                              }}
                            >
                              {renderFormattedInline(block.text)}
                            </blockquote>
                          ) : block.kind === "code" ? (
                            <pre
                              className="bc-code-pre"
                              style={{
                                borderRadius: 8,
                                background: "var(--code-bg)",
                                padding: "8px 10px",
                                fontSize: "12px",
                              }}
                            >
                              <code>{block.code}</code>
                            </pre>
                          ) : block.kind === "table" ? (
                            <InteractiveTableGrid
                              table={block.table}
                              activeSelectionKey={activeTargetKey}
                              pinnedSelectors={pinnedSelectors}
                              onSelectTableTarget={(target, key) =>
                                openDraftPopover(target, key)
                              }
                            />
                          ) : (
                            <p
                              style={{
                                margin: 0,
                                fontSize: "14.5px",
                                lineHeight: 1.75,
                                color: "var(--text-primary)",
                              }}
                            >
                              {renderFormattedInline(block.text)}
                            </p>
                          )}
                        </div>

                        {/* Quiet per-block annotate pill: fades in on paragraph hover (see .bc-block-annotate-btn) */}
                        <button
                          type="button"
                          data-testid={`block-annotate-btn-${String(block.blockIndex)}`}
                          className={`bc-block-annotate-btn ${isActive ? "active" : ""} ${
                            isPinned ? "pinned" : ""
                          } ${isHovered ? "visible" : ""}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            triggerBlockAnnotation();
                          }}
                          title="点击批注并修改这一段"
                          aria-label="💬 批注此段"
                        >
                          {isPinned
                            ? `已标 #${String(pinIndex + 1)}`
                            : "💬 批注此段"}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )
      ) : null}

      {/* ─── Mode D: Human-First Changes Highlight (`v1 → v2`, ZERO git headers) */}
      {activeTab === "changes" ? (
        <div
          data-testid="viewer-changes-surface"
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-subtle)",
            background: "var(--bg-surface)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "8px 12px",
              background: "var(--diff-add-bg)",
              borderBottom: "1px solid var(--border-subtle)",
              fontSize: "12px",
              color: "var(--diff-add-fg)",
              fontWeight: 600,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <span>
              ✨ v{String(Math.max(1, displayRevision - 1))} → v
              {String(displayRevision)} 修改对比（共 {String(changedBlocksCount)}{" "}
              处调整，绿色为新内容，删除线为旧内容）
            </span>
          </div>

          <div
            style={{
              padding: "10px 12px",
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            {humanDiffSegments.length === 0 ? (
              <div style={{ fontSize: "12.5px", color: "var(--text-muted)" }}>
                当前版本与上一版本内容一致。
              </div>
            ) : (
              humanDiffSegments.map((seg, segIdx) => {
                if (seg.kind === "unchanged") {
                  const nonEmptyLines = seg.lines.filter(
                    (l) => l.trim().length > 0,
                  );
                  const shouldCollapse =
                    nonEmptyLines.length > 4 && !expandedDiffUnchanged[segIdx];
                  const visibleLines = shouldCollapse
                    ? [
                        nonEmptyLines[0] ?? "",
                        nonEmptyLines[nonEmptyLines.length - 1] ?? "",
                      ]
                    : nonEmptyLines;

                  return (
                    <div
                      key={`eq_${String(segIdx)}`}
                      style={{
                        padding: "6px 10px",
                        borderRadius: 8,
                        color: "var(--text-secondary)",
                        fontSize: "12.8px",
                        lineHeight: 1.6,
                      }}
                    >
                      {shouldCollapse ? (
                        <>
                          <div>{visibleLines[0]}</div>
                          <button
                            type="button"
                            className="bc-btn sm"
                            style={{
                              margin: "6px 0",
                              fontSize: "11px",
                              padding: "2px 9px",
                              borderRadius: 99,
                            }}
                            onClick={() =>
                              setExpandedDiffUnchanged((prev) => ({
                                ...prev,
                                [segIdx]: true,
                              }))
                            }
                          >
                            ⋯ 展开中间 {String(nonEmptyLines.length - 2)} 行未改动内容
                          </button>
                          <div>{visibleLines[1]}</div>
                        </>
                      ) : (
                        visibleLines.map((line, lIdx) => (
                          <div key={lIdx}>{line}</div>
                        ))
                      )}
                    </div>
                  );
                }

                return (
                  <div
                    key={`chg_${String(segIdx)}`}
                    style={{
                      borderRadius: 10,
                      border: "1px solid var(--border-subtle)",
                      overflow: "hidden",
                    }}
                  >
                    {seg.removedLines.length > 0 ? (
                      <div
                        style={{
                          padding: "7px 11px",
                          background: "var(--diff-del-bg)",
                          color: "var(--diff-del-fg)",
                          fontSize: "12.5px",
                          lineHeight: 1.55,
                          textDecoration: "line-through",
                          opacity: 0.88,
                        }}
                      >
                        {seg.removedLines.map((l, idx) => (
                          <div key={`rm_${String(idx)}`}>{l || " "}</div>
                        ))}
                      </div>
                    ) : null}

                    {seg.addedLines.length > 0 ? (
                      <div
                        style={{
                          padding: "8px 11px",
                          background: "var(--diff-add-bg)",
                          color: "var(--diff-add-fg)",
                          fontSize: "13px",
                          lineHeight: 1.6,
                          borderLeft: "3px solid var(--accent-green)",
                          display: "flex",
                          alignItems: "flex-start",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          {seg.addedLines.map((l, idx) => (
                            <div key={`ad_${String(idx)}`}>{l || " "}</div>
                          ))}
                        </div>
                        <button
                          type="button"
                          className="bc-btn sm"
                          style={{
                            padding: "2px 8px",
                            fontSize: "11px",
                            borderRadius: 99,
                            flexShrink: 0,
                          }}
                          onClick={() =>
                            openDraftPopover(
                              {
                                anchor_kind: "text_quote",
                                label: `新修改片段 #${String(segIdx + 1)}`,
                                excerpt: seg.addedLines.join(" ").trim(),
                              },
                              `diff:${String(segIdx)}`,
                            )
                          }
                        >
                          💬 再微调这处
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </div>
      ) : null}

      {/* ─── Optional Technical Source / Unified Patch View (`</> 源码`) ────── */}
      {activeTab === "source" ? (
        <div
          data-testid="viewer-source-surface"
          style={{
            borderRadius: 12,
            border: "1px solid var(--border-subtle)",
            background: "var(--code-bg)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              padding: "7px 11px",
              background: "var(--bg-elevated)",
              borderBottom: "1px solid var(--border-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              flexWrap: "wrap",
              fontSize: "11.5px",
              color: "var(--text-secondary)",
            }}
          >
            <span>
              {sourceSubMode === "patch" && unifiedDiff
                ? "红色为删减内容，绿色为本版新增修订"
                : "点击行号可定位批注（按住 Shift 点击另一行可选中多行范围）"}
            </span>
            {unifiedDiff ? (
              <div style={{ display: "inline-flex", gap: 4 }}>
                <button
                  type="button"
                  className={`bc-btn sm ${sourceSubMode === "lines" ? "primary" : ""}`}
                  style={{ padding: "2px 8px", fontSize: "11px" }}
                  onClick={() => setSourceSubMode("lines")}
                >
                  源码行号
                </button>
                <button
                  type="button"
                  className={`bc-btn sm ${sourceSubMode === "patch" ? "primary" : ""}`}
                  style={{ padding: "2px 8px", fontSize: "11px" }}
                  onClick={() => setSourceSubMode("patch")}
                >
                  Unified Diff
                </button>
              </div>
            ) : null}
          </div>

          {sourceSubMode === "patch" && unifiedDiff ? (
            <div className="bc-diff-view" style={{ border: "none", borderRadius: 0 }}>
              {unifiedDiff.split("\n").map((line, idx) => {
                const cls =
                  line.startsWith("+++") ||
                  line.startsWith("---") ||
                  line.startsWith("@@")
                    ? "hunk"
                    : line.startsWith("+")
                      ? "add"
                      : line.startsWith("-")
                        ? "del"
                        : "ctx";
                return (
                  <div key={idx} className={`bc-diff-line ${cls}`}>
                    {line || " "}
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              style={{
                overflowX: "auto",
                padding: "6px 0",
                fontFamily:
                  "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                fontSize: "12px",
                lineHeight: 1.55,
              }}
            >
              {sourceLines.map((line, idx) => {
                const lineNo = idx + 1;
                const inActiveRange =
                  activeDraftTarget?.anchor_kind === "line_range" &&
                  activeDraftTarget.line_start !== undefined &&
                  activeDraftTarget.line_end !== undefined &&
                  lineNo >= activeDraftTarget.line_start &&
                  lineNo <= activeDraftTarget.line_end;
                return (
                  <div
                    key={lineNo}
                    style={{
                      display: "flex",
                      alignItems: "stretch",
                      background: inActiveRange
                        ? "rgba(59, 130, 246, 0.22)"
                        : "transparent",
                    }}
                  >
                    <button
                      type="button"
                      className="bc-source-line-num"
                      data-testid={`source-line-btn-${String(lineNo)}`}
                      onClick={(e) => handleSourceLineClick(lineNo, e.shiftKey)}
                      title={`点击批注第 ${String(lineNo)} 行`}
                      style={{
                        width: 44,
                        minWidth: 44,
                        padding: "0 8px",
                        border: "none",
                        borderRight: "1px solid var(--border-subtle)",
                        background: "transparent",
                        color: inActiveRange
                          ? "var(--accent-blue)"
                          : "var(--text-secondary)",
                        fontWeight: inActiveRange ? 700 : 600,
                        textAlign: "right",
                        fontSize: "11px",
                        userSelect: "none",
                      }}
                    >
                      {String(lineNo)}
                    </button>
                    <pre
                      style={{
                        margin: 0,
                        padding: "0 12px",
                        color: "var(--text-primary)",
                        whiteSpace: "pre",
                      }}
                    >
                      {line || " "}
                    </pre>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : null}

      {/* ─── Inline Annotation Popover (`data-testid="inline-annotation-popover"`) */}
      {activeDraftTarget ? (
        <div
          ref={popoverRef}
          data-testid="inline-annotation-popover"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setActiveDraftTarget(null);
              setActiveTargetKey(null);
            }
          }}
          style={{
            position: "sticky",
            bottom: 12,
            zIndex: 45,
            borderRadius: 14,
            border: "1px solid var(--accent-blue)",
            background: "var(--bg-elevated)",
            boxShadow: "var(--shadow-popover)",
            padding: "12px 13px",
            display: "flex",
            flexDirection: "column",
            gap: 9,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: "12.5px",
                fontWeight: 700,
                color: "var(--accent-sky)",
              }}
            >
              <MessageSquarePlus size={14} />
              <span>定点修改：{activeDraftTarget.label}</span>
            </div>
            <button
              type="button"
              className="bc-hover-btn"
              onClick={() => {
                setActiveDraftTarget(null);
                setActiveTargetKey(null);
              }}
              title="关闭批注框"
              style={{ padding: 2, color: "var(--text-muted)" }}
            >
              <X size={15} />
            </button>
          </div>

          {/* Quoted Snippet Chip */}
          <div
            title={activeDraftTarget.excerpt}
            style={{
              padding: "6px 10px",
              borderRadius: 9,
              background: "var(--bg-surface)",
              borderLeft: "3px solid var(--accent-sky)",
              fontSize: "12px",
              color: "var(--text-secondary)",
              lineHeight: 1.45,
            }}
          >
            「{truncateSnippet(activeDraftTarget.excerpt, 96)}」
          </div>

          {/* Quick Suggestion Chips */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {activeSuggestions.map((chip, idx) => (
              <button
                key={chip}
                type="button"
                data-testid={`suggestion-chip-${String(idx)}`}
                onClick={() => {
                  setInstructionInput((prev) =>
                    prev.trim().length === 0 ? chip : `${prev.trim()}；${chip}`,
                  );
                  instructionInputRef.current?.focus({ preventScroll: true });
                }}
                style={{
                  padding: "4px 9px",
                  borderRadius: 99,
                  border: "1px solid var(--border-strong)",
                  background: "var(--bg-surface)",
                  color: "var(--text-primary)",
                  fontSize: "11.5px",
                  fontWeight: 500,
                }}
              >
                + {chip}
              </button>
            ))}
          </div>

          {/* Revision Instruction Input */}
          <textarea
            ref={instructionInputRef}
            data-testid="inline-annotation-input"
            className="bc-field-textarea"
            rows={2}
            placeholder="用大白话说你想怎么改这处（按 Ctrl/⌘ + Enter 可立即让助手改）..."
            value={instructionInput}
            onChange={(e) => setInstructionInput(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSubmitSingleNow();
              }
            }}
            style={{ resize: "vertical", minHeight: 54 }}
          />

          {/* Dual Actions: Queue Pin OR Instant 1-Step Revision */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "flex-end",
              gap: 8,
              flexWrap: "wrap",
            }}
          >
            <button
              type="button"
              data-testid="add-annotation-pin-btn"
              className="bc-btn sm"
              disabled={isBusy || instructionInput.trim().length === 0}
              onClick={handleAddDraftPin}
            >
              <Plus size={13} />
              <span>加入修改单</span>
            </button>
            <button
              type="button"
              data-testid="submit-single-annotation-btn"
              className="bc-btn sm primary"
              disabled={isBusy || instructionInput.trim().length === 0}
              onClick={() => {
                void handleSubmitSingleNow();
              }}
            >
              <Sparkles size={13} />
              <span>
                {submitting ? "正在提交..." : "立即让助手改这处"}
              </span>
            </button>
          </div>
        </div>
      ) : null}

      {/* ─── Bottom Floating Batch Tray (`data-testid="annotation-batch-bar"`) */}
      {annotationsQueue.length >= 1 ? (
        <div
          data-testid="annotation-batch-bar"
          style={{
            position: "sticky",
            bottom: 0,
            zIndex: 30,
            borderRadius: 14,
            border: "1px solid var(--border-strong)",
            background: "var(--bg-elevated)",
            boxShadow: "var(--shadow-popover)",
            padding: "11px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span style={{ fontSize: "12px", fontWeight: 700 }}>
              📌 待提交修改单（已标 {String(annotationsQueue.length)} 处）
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              可继续点选多处后一次性提交
            </span>
          </div>

          {/* Pinned #1, #2 Badges */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {annotationsQueue.map((pin, idx) => (
              <span
                key={pin.annotation_id}
                data-testid={`annotation-pin-badge-${String(idx)}`}
                title={`定位：${pin.excerpt}\n修改要求：${pin.instruction}`}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  maxWidth: "100%",
                  padding: "4px 8px",
                  borderRadius: 99,
                  background: "var(--bg-surface)",
                  border: "1px solid var(--border-subtle)",
                  fontSize: "11.5px",
                }}
              >
                <strong style={{ color: "var(--accent-amber)", flexShrink: 0 }}>
                  #{String(idx + 1)}
                </strong>
                <span
                  style={{
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    maxWidth: 190,
                    color: "var(--text-primary)",
                  }}
                >
                  {pin.instruction}
                </span>
                <button
                  type="button"
                  data-testid={`remove-annotation-pin-${String(idx)}`}
                  onClick={() => handleRemovePin(pin.annotation_id)}
                  title={`移除 #${String(idx + 1)}`}
                  aria-label={`移除批注 #${String(idx + 1)}`}
                  style={{
                    border: "none",
                    background: "transparent",
                    color: "var(--text-muted)",
                    padding: "0 2px",
                    fontSize: "13px",
                    lineHeight: 1,
                    flexShrink: 0,
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>

          <input
            type="text"
            data-testid="annotation-batch-summary-input"
            className="bc-field-input"
            placeholder="整体补充说明（选填，例如：保持篇幅在一页内）"
            value={batchSummaryNote}
            onChange={(e) => setBatchSummaryNote(e.target.value)}
            style={{ padding: "6px 10px", fontSize: "12px" }}
          />

          <button
            type="button"
            data-testid="submit-batch-annotations-btn"
            className="bc-btn primary"
            disabled={isBusy}
            onClick={() => {
              void handleSubmitBatchQueue();
            }}
            style={{ width: "100%", justifyContent: "center" }}
          >
            <Send size={14} />
            <span>
              {submitting
                ? "正在提交修改单..."
                : `提交全部 ${String(annotationsQueue.length)} 处修改 → 生成新版本`}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
