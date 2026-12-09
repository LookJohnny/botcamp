import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it } from "vitest";
import {
  ConversationListProjector,
  VirtualMessageViewport,
  type ConversationListItem,
} from "../apps/web/src/index.js";
import { ContentPlatformEngine } from "../packages/content/src/index.js";
import {
  PolicyEngine,
  tokenizeSearchText,
  type IndexedDocumentInput,
  type TwoStageSearchEngine,
  type TwoStageSearchResult,
} from "../packages/policy/src/index.js";
import {
  ConversationSyncEngine,
  type SequencedConversationMessage,
} from "../packages/sync/src/index.js";
import { BotCampApiGateway } from "../services/api/src/index.js";

const enginesToClose: TwoStageSearchEngine[] = [];

function computeP95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  if (sorted.length === 0) {
    return 0;
  }
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil(sorted.length * 0.95) - 1,
  );
  return sorted[idx] ?? 0;
}

afterEach(() => {
  while (enginesToClose.length > 0) {
    const engine = enginesToClose.pop();
    engine?.close();
  }
});

describe("Step 5 (TASK-V07-STEP5): Two-Stage Same-Transaction Authorized Search, CJK Indexing & 1,000-Conv x 50,000-Msg Scale Benchmark", () => {
  it("AT-11 / AT-35: enforces zero side-channel leakage across 50 domains, verifies SQLite EXPLAIN QUERY PLAN index usage, and blocks immediately on org removal / grant revocation", () => {
    // Verify CJK Bigram + ASCII deterministic tokenization
    expect(tokenizeSearchText("邀请码注册")).toEqual([
      "邀请",
      "请码",
      "码注",
      "注册",
    ]);
    expect(tokenizeSearchText("绝密并购底稿2026")).toEqual([
      "绝密",
      "密并",
      "并购",
      "购底",
      "底稿",
      "2026",
    ]);

    const policy = new PolicyEngine();
    enginesToClose.push(policy.searchEngine);

    // Register target org member, external collaborator, and unrelated user
    policy.registerPrincipal({
      principal_id: "pr_org_member",
      principal_kind: "human",
      handle: "org_member",
      account_id: "acc_org_member",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_ext_grantee",
      principal_kind: "human",
      handle: "ext_grantee",
      account_id: "acc_ext_grantee",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_outsider",
      principal_kind: "human",
      handle: "outsider",
      account_id: "acc_outsider",
      owner_principal_id: null,
      managed_organization_id: null,
    });

    // Build 50 distinct private org/personal domains + 1 public channel domain
    const batchDocs: IndexedDocumentInput[] = [];
    for (let i = 1; i <= 50; i += 1) {
      const orgId = `org_tenant_${String(i)}`;
      const domId = `dom_private_${String(i)}`;
      policy.registerOrganization({
        organization_id: orgId,
        display_name: `Tenant Org ${String(i)}`,
        allow_external_collaboration: i === 25,
        allow_external_models: true,
      });
      policy.registerResourceDomain({
        resource_domain_id: domId,
        domain_kind: "organization",
        owner_principal_id: null,
        organization_id: orgId,
      });

      if (i === 25) {
        policy.addOrganizationMember(orgId, "pr_org_member");
        policy.putDomainObject(
          {
            object_id: "pdf_secret_ma_2026",
            resource_domain_id: domId,
            object_kind: "file",
            version: 1,
            title: "Project-Horizon-绝密并购底稿2026.pdf",
            body_text:
              "董事会机密：绝密并购底稿2026 核心估值模型与交割时间表。",
            allow_external_publish: false,
          },
          { skip_search_index: true },
        );
        batchDocs.push({
          object_id: "pdf_secret_ma_2026",
          resource_domain_id: domId,
          object_kind: "file",
          version: 1,
          title: "Project-Horizon-绝密并购底稿2026.pdf",
          body_text:
            "董事会机密：绝密并购底稿2026 核心估值模型与交割时间表。",
          status: "active",
          created_at: "2026-12-05T01:00:00.000Z",
        });
      } else {
        batchDocs.push({
          object_id: `doc_tenant_${String(i)}`,
          resource_domain_id: domId,
          object_kind: "file",
          version: 1,
          title: `Tenant-${String(i)}-Handbook.md`,
          body_text: `普通租户内部资料 ${String(i)}，包含季度总结与工作安排。`,
          status: "active",
          created_at: "2026-12-05T00:00:00.000Z",
        });
      }
    }

    // Public channel domain accessible to everyone including outsider
    policy.registerResourceDomain({
      resource_domain_id: "dom_public_square",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
      is_public: true,
    });
    batchDocs.push({
      object_id: "post_public_news",
      resource_domain_id: "dom_public_square",
      object_kind: "post",
      version: 1,
      title: "公开频道每周技术简报",
      body_text: "欢迎订阅 BotCamp 公开频道，查看本周工程进展。",
      status: "active",
      created_at: "2026-12-05T01:05:00.000Z",
    });

    policy.searchEngine.bulkUpsertDocuments(batchDocs);

    // 1. Unauthorized outsider searching rare confidential CJK phrase sees 0 hits & zero leakage
    const outsiderRes = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_outsider",
      query: "绝密并购底稿",
    });
    expect(outsiderRes.total_hits).toBe(0);
    expect(outsiderRes.hits).toEqual([]);
    expect(outsiderRes.scanned_unauthorized_domains).toBe(0);

    // Outsider can still search public channel posts cleanly
    const outsiderPublic = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_outsider",
      query: "技术简报",
      category: "post",
    });
    expect(outsiderPublic.total_hits).toBe(1);
    expect(outsiderPublic.hits[0]?.object_id).toBe("post_public_news");

    // 2. Authorized org member hits target confidential PDF & EXPLAIN QUERY PLAN uses composite index (no full SCAN!)
    const memberRes = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_org_member",
      query: "绝密并购底稿",
    });
    expect(memberRes.total_hits).toBe(1);
    expect(memberRes.hits[0]?.object_id).toBe("pdf_secret_ma_2026");
    expect(memberRes.query_plan_uses_index).toBe(true);

    const plan = policy.searchEngine.explainQueryPlan({
      resolved_principal_id: "pr_org_member",
      query: "绝密并购底稿",
    });
    expect(plan.uses_index).toBe(true);
    expect(plan.has_full_table_scan).toBe(false);
    expect(
      plan.plan_lines.some((line) => /USING\s+(?:COVERING\s+)?INDEX/i.test(line)),
    ).toBe(true);
    expect(
      plan.plan_lines.some((line) => /\bSCAN\s+indexed_documents\b/i.test(line)),
    ).toBe(false);

    // 3. External collaborator with object Grant hits doc, and immediately drops to 0 on Grant revocation
    policy.issueGrant({
      grant_id: "gr_ext_ma_doc",
      resource_domain_id: "dom_private_25",
      grantee_principal_id: "pr_ext_grantee",
      target_object_id: "pdf_secret_ma_2026",
      target_version: 1,
      allowed_actions: ["read", "search"],
      expires_at: null,
      revoked_at: null,
    });
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_ext_grantee",
        query: "绝密并购底稿",
      }).total_hits,
    ).toBe(1);

    policy.revokeGrant("gr_ext_ma_doc");
    expect(
      policy.searchAuthorizedObjects({
        resolved_principal_id: "pr_ext_grantee",
        query: "绝密并购底稿",
      }).total_hits,
    ).toBe(0);

    // 4. Removing member from organization immediately drops hits to 0 without full reindex (AT-11)
    policy.removeOrganizationMember("org_tenant_25", "pr_org_member");
    const afterRemovalRes = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_org_member",
      query: "绝密并购底稿",
    });
    expect(afterRemovalRes.total_hits).toBe(0);
    expect(afterRemovalRes.hits).toEqual([]);
  });

  it("AT-13: synchronizes two-stage search index immediately across public post publish, moderation takedown, and appeal restoration", () => {
    const policy = new PolicyEngine();
    enginesToClose.push(policy.searchEngine);
    const content = new ContentPlatformEngine({
      policy,
      searchEngine: policy.searchEngine,
    });

    policy.registerPrincipal({
      principal_id: "pr_author",
      principal_kind: "human",
      handle: "author",
      account_id: "acc_author",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_reader",
      principal_kind: "human",
      handle: "reader",
      account_id: "acc_reader",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerResourceDomain({
      resource_domain_id: "dom_pub_beta",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
      is_public: true,
    });

    content.createChannel({
      channel_id: "chan_beta",
      resource_domain_id: "dom_pub_beta",
      title: "产品内测公告板",
      visibility: "public",
      publisher_principal_ids: ["pr_author"],
    });

    // 1. Publish public post -> search immediately finds 1 hit
    const post = content.publishPost({
      channel_id: "chan_beta",
      author_principal_id: "pr_author",
      title: "BotCamp v0.7 限时内测通道开放",
      body: "欢迎通过限时内测通道体验本地受控工作区与两阶段检索引擎。",
    });

    const beforeTakedown = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_reader",
      query: "限时内测通道",
      category: "post",
    });
    expect(beforeTakedown.total_hits).toBe(1);
    expect(beforeTakedown.hits[0]?.object_id).toBe(post.post_id);

    // 2. Report & moderate as removed -> search immediately drops to 0 hits!
    const report = content.reportPost({
      post_id: post.post_id,
      reporter_principal_id: "pr_reader",
      reason: "Suspicious announcement review",
    });
    content.moderateReport(report.report_id, "removed");

    const afterTakedown = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_reader",
      query: "限时内测通道",
      category: "post",
    });
    expect(afterTakedown.total_hits).toBe(0);
    expect(afterTakedown.hits).toEqual([]);

    // 3. Appeal restored -> re-indexed and search restores 1 hit!
    content.moderateReport(report.report_id, "appealed_restored");

    const afterRestore = policy.searchAuthorizedObjects({
      resolved_principal_id: "pr_reader",
      query: "限时内测通道",
      category: "post",
    });
    expect(afterRestore.total_hits).toBe(1);
    expect(afterRestore.hits[0]?.object_id).toBe(post.post_id);
  });

  it("AT-29: aggregates pending decisions at the top banner and prevents 20 background agent progress updates from hijacking rank in a 1,000-conversation list", () => {
    const baseTimeMs = Date.parse("2026-12-05T00:00:00.000Z");
    const items: ConversationListItem[] = [];

    for (let rank = 1; rank <= 1_000; rank += 1) {
      const ts = new Date(baseTimeMs - rank * 60_000).toISOString();
      const convId =
        rank === 1
          ? "conv_human_top"
          : rank === 500
            ? "conv_bot_bg"
            : `conv_slot_${String(rank).padStart(4, "0")}`;
      items.push({
        conversation_id: convId,
        title:
          rank === 1
            ? "Alice & Bob 产品讨论"
            : rank === 500
              ? "后台重构助手任务"
              : `日常会话 ${String(rank)}`,
        kind: rank === 500 ? "agent_task" : "direct",
        last_human_or_delivery_at: ts,
        last_agent_progress_at: null,
        latest_status_summary: `初始摘要 ${String(rank)}`,
        pending_decision_count: 0,
        unread_count: 0,
        muted: false,
      });
    }

    const projector = new ConversationListProjector(items);
    const initial = projector.project();
    expect(initial.ordered_conversations).toHaveLength(1_000);
    expect(initial.ordered_conversations[0]?.conversation_id).toBe(
      "conv_human_top",
    );
    expect(initial.ordered_conversations[499]?.conversation_id).toBe(
      "conv_bot_bg",
    );
    expect(initial.needs_decision_banner).toEqual([]);

    // Push 20 rapid routine agent progress updates to `conv_bot_bg` with brand-new timestamps
    for (let step = 1; step <= 20; step += 1) {
      projector.applyAgentProgressUpdate({
        conversation_id: "conv_bot_bg",
        progress_summary: `后台执行进展 step ${String(step)}/20`,
        occurred_at: new Date(baseTimeMs + step * 5_000).toISOString(),
      });
    }

    const afterProgress = projector.project();
    // `conv_bot_bg` summary updated in place, yet rank stays pinned at 500 (index 499) and `conv_human_top` stays #1!
    expect(afterProgress.ordered_conversations[0]?.conversation_id).toBe(
      "conv_human_top",
    );
    expect(afterProgress.ordered_conversations[499]?.conversation_id).toBe(
      "conv_bot_bg",
    );
    expect(afterProgress.ordered_conversations[499]?.latest_status_summary).toBe(
      "后台执行进展 step 20/20",
    );
    expect(afterProgress.needs_decision_banner).toEqual([]);

    // Transition `conv_bot_bg` into `waiting_approval` -> surfaces immediately in top `needs_decision_banner`
    projector.applyWaitingApprovalEvent({
      conversation_id: "conv_bot_bg",
      decision_summary: "请确认是否将受控副本变更集回写至源项目目录",
      occurred_at: new Date(baseTimeMs + 200_000).toISOString(),
    });

    const afterApproval = projector.project();
    expect(afterApproval.total_pending_decisions).toBe(1);
    expect(afterApproval.needs_decision_banner).toHaveLength(1);
    expect(afterApproval.needs_decision_banner[0]?.conversation_id).toBe(
      "conv_bot_bg",
    );
    expect(afterApproval.needs_decision_banner[0]?.summary).toContain(
      "回写至源项目目录",
    );
  });

  it("AT-35: benchmarks 1,000 conversations x 50,000 messages + 10,000 indexed docs over 100 samples (switch p95 <= 200ms, /v1/search p95 <= 300ms)", async () => {
    // 1. Populate 1,000 conversations including 1 heavy conversation with 50,000 monotonic messages
    const sync = new ConversationSyncEngine();
    const viewport = new VirtualMessageViewport<SequencedConversationMessage>({
      row_height_px: 64,
      viewport_height_px: 640,
      overscan_count: 8,
    });

    const heavyConvId = "conv_heavy_50k";
    for (let seq = 1; seq <= 50_000; seq += 1) {
      sync.appendMessage({
        conversation_id: heavyConvId,
        resource_domain_id: "dom_user_main",
        sender_principal_id: "pr_bench_user",
        client_message_id: `cm_50k_${String(seq)}`,
        body: `第 ${String(seq)} 条历史协作消息内容`,
        created_at: "2026-12-05T00:00:00.000Z",
      });
    }
    viewport.setConversationMessages(
      heavyConvId,
      sync.getConversationStream(heavyConvId),
    );

    // Populate 999 peer cached conversations
    for (let c = 1; c <= 999; c += 1) {
      const cid = `conv_peer_${String(c)}`;
      sync.appendMessage({
        conversation_id: cid,
        resource_domain_id: "dom_user_main",
        sender_principal_id: "pr_bench_user",
        client_message_id: `cm_peer_${String(c)}_1`,
        body: `会话 ${String(c)} 概览消息`,
        created_at: "2026-12-05T00:00:00.000Z",
      });
      viewport.setConversationMessages(cid, sync.getConversationStream(cid));
    }

    // Configure distinct draft & historical scroll position (is_pinned_at_bottom = false) on heavy 50k conv
    const historyScrollPx = 12_000 * 64;
    viewport.store.updateDraft(heavyConvId, "待发送的长会话草稿内容");
    viewport.store.updateScrollPosition(heavyConvId, historyScrollPx, false);
    viewport.store.updateDraft("conv_peer_42", "另一个会话的独立草稿");

    // Verify incoming message does NOT yank user reading history back to bottom!
    const afterIncoming = viewport.appendMessage(heavyConvId, {
      message_id: "msg_50001",
      conversation_id: heavyConvId,
      resource_domain_id: "dom_user_main",
      sender_principal_id: "pr_peer",
      client_message_id: "cm_50001",
      seq: 50_001,
      body: "新到达的底部消息",
      cited_object_ids: [],
      created_at: "2026-12-05T01:10:00.000Z",
    });
    expect(afterIncoming.is_pinned_at_bottom).toBe(false);
    expect(afterIncoming.scroll_offset_px).toBe(historyScrollPx);

    // Run 100 sampled switches alternating between the 50,000-message conversation and peer conversations
    const switchSamplesMs: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const targetConv =
        i % 2 === 0 ? heavyConvId : `conv_peer_${String((i % 999) + 1)}`;
      const t0 = performance.now();
      const switched = viewport.switchToConversation(targetConv);
      const elapsed = performance.now() - t0;
      switchSamplesMs.push(elapsed);

      if (targetConv === heavyConvId) {
        expect(switched.view_state.draft_text).toBe("待发送的长会话草稿内容");
        expect(switched.view_state.scroll_offset_px).toBe(historyScrollPx);
        expect(switched.viewport.total_messages).toBe(50_001);
        expect(switched.viewport.visible_items.length).toBeLessThanOrEqual(30);
        expect(switched.viewport.start_index).toBe(12_000 - 8);
      }
    }

    const switchP95Ms = computeP95(switchSamplesMs);
    expect(switchP95Ms).toBeLessThanOrEqual(200);

    // 2. Populate 10,000 cross-domain Chinese/English indexed documents via BotCampApiGateway
    const gateway = new BotCampApiGateway({ deploymentMode: "saas" });
    enginesToClose.push(gateway.searchEngine);

    gateway.policy.registerPrincipal({
      principal_id: "pr_bench_user",
      principal_kind: "human",
      handle: "bench_user",
      account_id: "acc_bench",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_user_main",
      domain_kind: "personal",
      owner_principal_id: "pr_bench_user",
      organization_id: null,
    });
    gateway.policy.registerResourceDomain({
      resource_domain_id: "dom_public_bench",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
      is_public: true,
    });

    // 20 unauthorized other-tenant domains that also contain target keywords (must NEVER leak!)
    for (let d = 1; d <= 20; d += 1) {
      gateway.policy.registerOrganization({
        organization_id: `org_other_${String(d)}`,
        display_name: `Other Org ${String(d)}`,
        allow_external_collaboration: false,
        allow_external_models: false,
      });
      gateway.policy.registerResourceDomain({
        resource_domain_id: `dom_other_${String(d)}`,
        domain_kind: "organization",
        owner_principal_id: null,
        organization_id: `org_other_${String(d)}`,
      });
    }

    const keywords = [
      "邀请码注册",
      "受控工作区",
      "双层凭证隔离",
      "物理急停回执",
      "两阶段鉴权索引",
      "发布草稿审核",
      "增量游标同步",
      "本地连接器探测",
      "频道引用版本",
      "异常回归测试",
    ] as const;

    const docs10k: IndexedDocumentInput[] = [];
    for (let i = 0; i < 10_000; i += 1) {
      const isAccessible = i < 2_500;
      const domainId = isAccessible
        ? i % 2 === 0
          ? "dom_user_main"
          : "dom_public_bench"
        : `dom_other_${String((i % 20) + 1)}`;
      const isHotDoc = i % 25 === 0;
      const kw = keywords[Math.floor(i / 25) % keywords.length] ?? "邀请码注册";
      const body = isHotDoc
        ? `核心需求 ${kw}：文档编号 ${String(i)}，包含中英文混合标签 BotCampV07Benchmark。`
        : `常规归档记录编号 ${String(i)}，领域流水日志条目。`;

      docs10k.push({
        object_id: `bench_doc_${String(i)}`,
        resource_domain_id: domainId,
        conversation_id: isAccessible
          ? `conv_peer_${String((i % 999) + 1)}`
          : null,
        object_kind: i % 3 === 0 ? "post" : "message",
        version: 1,
        title: isHotDoc ? `专题文档-${kw}-${String(i)}` : `记录-${String(i)}`,
        body_text: body,
        status: "active",
        created_at: `2026-12-05T00:${String(Math.floor(i / 600) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.000Z`,
      });
    }
    gateway.searchEngine.bulkUpsertDocuments(docs10k);
    expect(gateway.searchEngine.getIndexedDocumentCount()).toBe(10_000);

    // Execute 100 sampled full GET /v1/search requests across the 10,000-document multi-tenant index
    const searchSamplesMs: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      const kw = keywords[i % keywords.length] ?? "邀请码注册";
      const t0 = performance.now();
      const res = await gateway.dispatch({
        method: "GET",
        path: `/v1/search?q=${encodeURIComponent(kw)}&limit=20`,
        headers: { "x-principal-id": "pr_bench_user" },
      });
      const elapsed = performance.now() - t0;
      searchSamplesMs.push(elapsed);

      expect(res.status).toBe(200);
      const body = res.body as TwoStageSearchResult;
      expect(body.total_hits).toBeGreaterThan(0);
      expect(body.query_plan_uses_index).toBe(true);
      expect(body.scanned_unauthorized_domains).toBe(0);
      // Zero leakage from any of the 20 unauthorized tenant domains!
      for (const hit of body.hits) {
        expect(
          hit.resource_domain_id === "dom_user_main" ||
            hit.resource_domain_id === "dom_public_bench",
        ).toBe(true);
      }
    }

    const searchP95Ms = computeP95(searchSamplesMs);
    expect(searchP95Ms).toBeLessThanOrEqual(300);
  });
});
