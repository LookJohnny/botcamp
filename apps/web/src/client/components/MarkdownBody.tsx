import { Check, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";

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

function renderInlineTokens(
  text: string,
  onClickMention?: (handle: string) => void,
  onClickTag?: (tag: string) => void,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex =
    /(\*\*[^*]+\*\*|`[^`]+`|(?:^|[^\w@])@[a-zA-Z0-9_]{2,32}|(?:^|[\s,，。；;])#[\p{L}\p{N}_-]{1,32})/gu;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let keyCounter = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    const raw = match[0];
    const startIdx = match.index;
    if (startIdx > lastIdx) {
      nodes.push(text.slice(lastIdx, startIdx));
    }

    if (raw.startsWith("**") && raw.endsWith("**")) {
      nodes.push(<strong key={`b_${String(keyCounter++)}`}>{raw.slice(2, -2)}</strong>);
    } else if (raw.startsWith("`") && raw.endsWith("`")) {
      nodes.push(
        <code key={`c_${String(keyCounter++)}`} className="bc-inline-code">
          {raw.slice(1, -1)}
        </code>,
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
  const segments: { readonly kind: "text" | "code"; readonly content: string; readonly lang?: string }[] = [];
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
      content: (match[2] ?? "").replace(/\n$/, ""),
    });
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", content: text.slice(lastIndex) });
  }

  const renderTextBlock = (block: string, segIdx: number): ReactNode => {
    const lines = block.split("\n");
    const elements: ReactNode[] = [];
    let listItems: string[] = [];

    const flushList = (): void => {
      if (listItems.length === 0) return;
      const items = [...listItems];
      listItems = [];
      elements.push(
        <ul key={`ul_${String(segIdx)}_${String(elements.length)}`}>
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineTokens(item, onClickMention, onClickTag)}</li>
          ))}
        </ul>,
      );
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? "";
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        flushList();
        continue;
      }
      if (/^#{1,4}\s+/.test(trimmed)) {
        flushList();
        const headingText = trimmed.replace(/^#{1,4}\s+/, "");
        elements.push(
          <h4 key={`h_${String(segIdx)}_${String(i)}`}>
            {renderInlineTokens(headingText, onClickMention, onClickTag)}
          </h4>,
        );
        continue;
      }
      if (/^[-*•]\s+/.test(trimmed) || /^\d+\.\s+/.test(trimmed)) {
        listItems.push(trimmed.replace(/^(?:[-*•]|\d+\.)\s+/, ""));
        continue;
      }
      flushList();
      elements.push(
        <p key={`p_${String(segIdx)}_${String(i)}`}>
          {renderInlineTokens(line, onClickMention, onClickTag)}
        </p>,
      );
    }
    flushList();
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
