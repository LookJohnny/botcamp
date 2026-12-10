import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCleanDocAttachmentExcerpt,
  buildCliMemoryPulseReceiptSummary,
  isBotcampMemoryAttachment,
  isCliMemoryPulseCallbackMessage,
  type CliPulseMessageSenderLike,
} from "../apps/web/src/client/cli-memory-helpers.js";
import type { MessageAttachment } from "../apps/web/src/client/types.js";

const BOT_SENDER: CliPulseMessageSenderLike = {
  handle: "antigravity_cli",
  display_name: "Antigravity",
  kind: "bot",
};

const HUMAN_SENDER: CliPulseMessageSenderLike = {
  handle: "alice",
  display_name: "Alice",
  kind: "human",
};

describe("v5.0 CLI Callback Conversation & Trigger Hub Readability Redesign", () => {
  const repoRoot = process.cwd();
  const clientRoot = path.join(repoRoot, "apps/web/src/client");
  const componentsRoot = path.join(clientRoot, "components");
  const read = (filePath: string): string => fs.readFileSync(filePath, "utf8");

  it("1) detects BOTCAMP_MEMORY.md attachments and legacy/modern pulse callback summaries while leaving human chat & offline/error notices untouched", () => {
    const memoryAtt: MessageAttachment = {
      kind: "doc",
      title: "BOTCAMP_MEMORY.md",
      filename: "BOTCAMP_MEMORY.md",
      content: "# BOTCAMP_MEMORY.md\n\n## 工作上下文\n- 核心项目",
    };
    const regularDocAtt: MessageAttachment = {
      kind: "doc",
      title: "release-checklist.md",
      filename: "release-checklist.md",
      content: "# 发布核对清单\n\n- **第一步**：检查证书",
    };

    expect(isBotcampMemoryAttachment(memoryAtt)).toBe(true);
    expect(
      isBotcampMemoryAttachment({
        filename: "~/.botcamp/BOTCAMP_MEMORY.md",
        title: "记忆账本",
      }),
    ).toBe(true);
    expect(isBotcampMemoryAttachment(regularDocAtt)).toBe(false);

    // Legacy 25-line bullet wall with BOTCAMP_MEMORY.md attachment
    expect(
      isCliMemoryPulseCallbackMessage(
        {
          sender: BOT_SENDER,
          body: "🧠 **已完成本机 CLI 记忆检索与需求发现**（来源：`antigravity`）\n\n- **显性需求**：9 项\n- **潜在需求**：6 项",
          attachments: [memoryAtt],
        },
        true,
      ),
    ).toBe(true);

    // Modern concise pulse summary inside CLI memory thread even without attachment
    expect(
      isCliMemoryPulseCallbackMessage(
        {
          sender: BOT_SENDER,
          body: "已从本机 Antigravity 记忆整理出 15 张意图卡片（9 项显性任务 · 6 项潜在机会）。",
          attachments: [],
        },
        true,
      ),
    ).toBe(true);

    // Human message in the callback thread is NEVER suppressed
    expect(
      isCliMemoryPulseCallbackMessage(
        {
          sender: HUMAN_SENDER,
          body: "请把每周五下午的客户验收也加进记忆意图卡片",
          attachments: [],
        },
        true,
      ),
    ).toBe(false);

    // Offline queue notice & failure notice are preserved as readable status bubbles
    expect(
      isCliMemoryPulseCallbackMessage(
        {
          sender: BOT_SENDER,
          body: "⏳ 本机 Runner 当前离线或 CLI 暂未就绪，你的反馈已安全排队。",
          attachments: [],
        },
        true,
      ),
    ).toBe(false);
    expect(
      isCliMemoryPulseCallbackMessage(
        {
          sender: BOT_SENDER,
          body: "⚠️ 本机 antigravity CLI 记忆检索脉冲未能完成：timeout",
          attachments: [],
        },
        true,
      ),
    ).toBe(false);
  });

  it("2) formats single-line editorial pulse receipt copy accurately across legacy bullet dumps, modern summaries, and feedback updates", () => {
    const legacySummary = buildCliMemoryPulseReceiptSummary({
      sender: BOT_SENDER,
      body: [
        "🧠 **已完成本机 CLI 记忆检索与需求发现**（来源：`antigravity`）",
        "",
        "- **显性需求**：9 项（对齐多语言官网、核查证书 等）",
        "- **潜在需求**：6 项（每日构建巡检 等）",
        "- **记忆账本**：`~/.botcamp/BOTCAMP_MEMORY.md`",
      ].join("\n"),
      attachments: [],
    });
    expect(legacySummary).toBe(
      "已从本机 Antigravity 记忆为你整理出 15 张意图卡片",
    );

    const modernSummary = buildCliMemoryPulseReceiptSummary({
      sender: { ...BOT_SENDER, handle: "codex_cli", display_name: "Codex" },
      body: "已从本机 Codex 记忆整理出 8 张意图卡片（5 项显性任务 · 3 项潜在机会）。",
      attachments: [],
    });
    expect(modernSummary).toBe("已从本机 Codex 记忆为你整理出 8 张意图卡片");

    const feedbackSummary = buildCliMemoryPulseReceiptSummary(
      {
        sender: { ...BOT_SENDER, handle: "claude_cli" },
        body: "🧠 **已根据你的反馈完成 CLI 记忆维护**（来源：`claude`）",
        attachments: [],
      },
      {
        counts: {
          total: 11,
          explicit_count: 7,
          latent_count: 4,
          scheduled_count: 3,
        },
        intents: [],
      },
    );
    expect(feedbackSummary).toBe(
      "已根据你的反馈更新本机 Claude Code 记忆，整理出 11 张意图卡片",
    );
  });

  it("3) strips #, **, code fences, and machine JSON index noise from doc attachment previews", () => {
    const noisyMarkdown = [
      "# **产品上线验收清单**",
      "",
      "> 请在周五 18:00 前逐项核对",
      "",
      "- **根域证书**：确认 `HTTPS` 自动续期状态正常",
      "- [多语言官网](file:///app/index.html)：完成中英日三语对齐",
      "",
      "```json",
      '{"raw_internal_dump": true}',
      "```",
      "<!-- BOTCAMP_MEMORY_INDEX_START -->",
      '{"intents":[{"intent_id":"hidden_machine_id"}]}',
      "<!-- BOTCAMP_MEMORY_INDEX_END -->",
    ].join("\n");

    const excerpt = buildCleanDocAttachmentExcerpt(noisyMarkdown);
    expect(excerpt).toContain("产品上线验收清单");
    expect(excerpt).toContain("请在周五 18:00 前逐项核对");
    expect(excerpt).not.toContain("#");
    expect(excerpt).not.toContain("**");
    expect(excerpt).not.toContain("```");
    expect(excerpt).not.toContain("raw_internal_dump");
    expect(excerpt).not.toContain("hidden_machine_id");
  });

  it("4) wires standalone <IntentTaskPostCard /> stream in ImStage & CliMemoryHubModal on a widened 1040px #f3f2ee gallery with zero raw 600-char <pre> dumps", () => {
    const imSrc = read(path.join(componentsRoot, "ImStage.tsx"));
    expect(imSrc).toContain("<IntentTaskPostCard");
    expect(imSrc).toContain('data-testid="cli-memory-intent-feed"');
    expect(imSrc).toContain('testId: "cli-thread-filter-all"');
    expect(imSrc).toContain('testId: "cli-thread-filter-explicit"');
    expect(imSrc).toContain('testId: "cli-thread-filter-latent"');
    expect(imSrc).toContain('testId: "cli-thread-filter-scheduled"');
    expect(imSrc).toContain('label: "全部"');
    expect(imSrc).toContain('label: "显性任务"');
    expect(imSrc).toContain('label: "潜在机会"');
    expect(imSrc).toContain('label: "已开启定时"');
    expect(imSrc).toContain("阅读记忆账本 (BOTCAMP_MEMORY.md)");
    expect(imSrc).toContain('data-testid="cli-thread-chat-section"');
    expect(imSrc).toContain('data-testid="doc-attachment-preview-card"');
    // Raw 600-char <pre><code> dump is completely eliminated from ImStage
    expect(imSrc).not.toContain("att.content.slice(0, 600)");

    const appSrc = read(path.join(clientRoot, "App.tsx"));
    expect(appSrc).toContain("onScheduleCliIntent={handleScheduleCliIntent}");
    expect(appSrc).toContain("onDelegateCliIntent={handleDelegateCliIntent}");
    expect(appSrc).toContain(
      "onUpdateCliIntentStatus={handleUpdateCliIntentStatus}",
    );
    expect(appSrc).toContain(
      "onBatchScheduleCliIntents={handleBatchScheduleCliIntents}",
    );

    const modalSrc = read(path.join(componentsRoot, "CliMemoryHubModal.tsx"));
    expect(modalSrc).toContain("<IntentTaskPostCard");
    expect(modalSrc).toContain("onScheduleIntent={handleScheduleIntentFromCard}");
    expect(modalSrc).toContain("onDelegateToCli={handleDelegateIntentFromCard}");
    expect(modalSrc).toContain("onUpdateStatus={handlePatchIntentStatus}");

    const cssSrc = read(path.join(clientRoot, "styles/cli-memory.css"));
    expect(cssSrc).toContain("width: min(1040px, calc(100vw - 32px));");
    expect(cssSrc).toContain("background: #f3f2ee;");
    expect(cssSrc).toContain("max-width: 920px;");
    expect(cssSrc).toContain("gap: 20px;");
    expect(cssSrc).toContain(".bc-doc-preview-card");
    expect(cssSrc).toContain(".bc-cli-pulse-receipt");
  });
});
