import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import { PolicyEngine } from "@botcamp/policy";
import { CONTENT_PACKAGE, ContentPlatformEngine } from "../src/index.js";

describe("@botcamp/content channels, live-citation revocation, bounded bundles & safe publish (AT-01, AT-04, AT-07, AT-11, AT-13)", () => {
  it("exposes frozen node package boundary", () => {
    expect(CONTENT_PACKAGE.name).toBe("@botcamp/content");
    expect(CONTENT_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("enforces bounded 'Send to Agent' citations, blocks unselected attachments/bookmarks, revokes private bookmarks on removal, and guards public drafts", () => {
    const policy = new PolicyEngine();
    policy.registerPrincipal({
      principal_id: "pr_editor",
      principal_kind: "human",
      handle: "editor",
      account_id: "acc_ed",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_reader",
      principal_kind: "human",
      handle: "reader",
      account_id: "acc_rd",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    policy.registerPrincipal({
      principal_id: "pr_bot_1",
      principal_kind: "agent",
      handle: "bot1",
      account_id: null,
      owner_principal_id: "pr_reader",
      managed_organization_id: null,
    });
    policy.registerResourceDomain({
      resource_domain_id: "dom_priv_chan",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });
    policy.registerResourceDomain({
      resource_domain_id: "dom_pub_chan",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });
    policy.addSharedConversationMember("dom_priv_chan", "pr_editor");
    policy.addSharedConversationMember("dom_priv_chan", "pr_reader");

    const content = new ContentPlatformEngine({
      policy,
      maxPostsPerMinute: 3,
    });

    content.createChannel({
      channel_id: "chan_private",
      resource_domain_id: "dom_priv_chan",
      title: "Internal Strategy",
      visibility: "private_invite",
      publisher_principal_ids: ["pr_editor"],
    });
    content.createChannel({
      channel_id: "chan_public",
      resource_domain_id: "dom_pub_chan",
      title: "BotCamp Public Bulletin",
      visibility: "public",
      publisher_principal_ids: ["pr_editor"],
    });

    const p1 = content.publishPost({
      channel_id: "chan_private",
      author_principal_id: "pr_editor",
      title: "Q4 Confidential Roadmap",
      body: "Private roadmap text",
      attachment_ids: ["att_allowed_1", "att_secret_2"],
      allow_external_publish: false,
      nowMs: 1_000,
    });

    // Bounded citation grants ONLY p1@1 + att_allowed_1; att_secret_2 MUST return 403! (AT-04)
    const bundle = content.createBoundedCitationBundle({
      delegator_principal_id: "pr_reader",
      agent_principal_id: "pr_bot_1",
      selected_post_versions: [{ post_id: p1.post_id, version: 1 }],
      selected_attachment_ids: ["att_allowed_1"],
    });
    expect(
      content.readViaBoundedBundle({
        bundle_id: bundle.bundle_id,
        agent_principal_id: "pr_bot_1",
        target_kind: "attachment",
        target_ref: "att_allowed_1",
      }),
    ).toContain("att_allowed_1");

    expect(() =>
      content.readViaBoundedBundle({
        bundle_id: bundle.bundle_id,
        agent_principal_id: "pr_bot_1",
        target_kind: "attachment",
        target_ref: "att_secret_2",
      }),
    ).toThrow(BotCampApiError);

    // Bookmark in private channel immediately becomes inaccessible when member is removed (AT-11)
    const bm = content.bookmarkPost({
      principal_id: "pr_reader",
      post_id: p1.post_id,
      version: 1,
      mode: "live_citation",
    });
    expect(content.readBookmark("pr_reader", bm.bookmark_id).accessible).toBe(
      true,
    );
    policy.removeSharedConversationMember("dom_priv_chan", "pr_reader");
    const afterRemoval = content.readBookmark("pr_reader", bm.bookmark_id);
    expect(afterRemoval.accessible).toBe(false);
    expect(afterRemoval.body).toBeNull();

    // Exporting non-exportable source to public channel is blocked at draft preview! (AT-07)
    expect(() =>
      content.createPublicationDraft({
        requester_principal_id: "pr_editor",
        target_channel_id: "chan_public",
        title: "Leaked Summary",
        body: "Derived from private post",
        source_post_refs: [`${p1.post_id}@1`],
      }),
    ).toThrow(/forbids republication/);

    // Compliant draft requires human confirmation -> publishes independent PostVersion
    const draft = content.createPublicationDraft({
      requester_principal_id: "pr_editor",
      target_channel_id: "chan_public",
      title: "Clean Release Notes",
      body: "Approved public summary",
    });
    expect(() =>
      content.confirmAndPublishDraft({
        draft_id: draft.draft_id,
        human_reviewer_principal_id: "pr_bot_1",
        reviewer_is_human: false,
      }),
    ).toThrow(BotCampApiError);

    const pubPost = content.confirmAndPublishDraft({
      draft_id: draft.draft_id,
      human_reviewer_principal_id: "pr_editor",
      reviewer_is_human: true,
    });
    expect(pubPost.status).toBe("published");

    // Rate limiting & moderation report flow (AT-13)
    const rep = content.reportPost({
      post_id: pubPost.post_id,
      reporter_principal_id: "pr_reader",
      reason: "Spam check",
    });
    expect(content.moderateReport(rep.report_id, "removed").status).toBe(
      "removed",
    );
    expect(
      content.moderateReport(rep.report_id, "appealed_restored").status,
    ).toBe("appealed_restored");
  });
});
