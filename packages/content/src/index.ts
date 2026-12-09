import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
} from "@botcamp/contracts";
import type { PolicyEngine, TwoStageSearchEngine } from "@botcamp/policy";

export const CONTENT_PACKAGE = definePackageBoundary({
  name: "@botcamp/content",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Channels, PostVersion, bookmarks, bounded Agent citations, safe publication drafts, and rate-limited content moderation.",
});

export interface ChannelRecord {
  readonly channel_id: string;
  readonly resource_domain_id: string;
  readonly title: string;
  readonly visibility: "public" | "private_invite";
  readonly publisher_principal_ids: readonly string[];
}

export interface PostVersionRecord {
  readonly post_id: string;
  readonly version: number;
  readonly channel_id: string;
  readonly resource_domain_id: string;
  readonly author_principal_id: string;
  readonly author_is_agent: boolean;
  readonly title: string;
  readonly body: string;
  readonly attachment_ids: readonly string[];
  readonly allow_external_publish: boolean;
  readonly status: "published" | "removed";
  readonly published_at: string;
}

export interface BookmarkEntry {
  readonly bookmark_id: string;
  readonly owner_principal_id: string;
  readonly post_id: string;
  readonly version: number;
  readonly mode: "live_citation" | "authorized_copy";
  readonly snapshot_copy_body: string | null;
}

export interface BoundedTaskCitationBundle {
  readonly bundle_id: string;
  readonly agent_principal_id: string;
  readonly allowed_post_versions: readonly string[];
  readonly allowed_attachment_ids: readonly string[];
}

export interface PublicationDraft {
  readonly draft_id: string;
  readonly target_channel_id: string;
  readonly audience_visibility: "public" | "private_invite";
  readonly title: string;
  readonly body: string;
  readonly source_object_ids: readonly string[];
  readonly requires_human_review: true;
  readonly revocation_boundary_notice: string;
  published_post_id: string | null;
}

export interface ModerationReport {
  readonly report_id: string;
  readonly post_id: string;
  readonly reporter_principal_id: string;
  readonly reason: string;
  readonly status: "pending" | "removed" | "appealed_restored";
}

/**
 * Channels, Bookmarks, Bounded Citations & Safe Publication Engine (Chapter 7, AT-01, AT-04, AT-07, AT-11, AT-13).
 */
export class ContentPlatformEngine {
  private readonly policy: PolicyEngine;
  private readonly searchEngine: TwoStageSearchEngine;
  private readonly channels = new Map<string, ChannelRecord>();
  private readonly posts = new Map<string, PostVersionRecord>();
  private readonly bookmarks = new Map<string, BookmarkEntry>();
  private readonly citationBundles = new Map<string, BoundedTaskCitationBundle>();
  private readonly drafts = new Map<string, PublicationDraft>();
  private readonly reports = new Map<string, ModerationReport>();
  private readonly mutedChannels = new Set<string>();
  private readonly postTimestampsByAuthor = new Map<string, number[]>();
  private readonly maxPostsPerMinute: number;
  private serial = 1;

  constructor(options: {
    readonly policy: PolicyEngine;
    readonly searchEngine?: TwoStageSearchEngine;
    readonly maxPostsPerMinute?: number;
  }) {
    this.policy = options.policy;
    this.searchEngine = options.searchEngine ?? options.policy.searchEngine;
    this.maxPostsPerMinute = options.maxPostsPerMinute ?? 5;
  }

  private nextId(prefix: string): string {
    return `${prefix}_${String(this.serial++)}`;
  }

  createChannel(channel: ChannelRecord): ChannelRecord {
    const frozen = Object.freeze({
      ...channel,
      publisher_principal_ids: Object.freeze([...channel.publisher_principal_ids]),
    });
    this.channels.set(channel.channel_id, frozen);
    return frozen;
  }

  listChannels(): readonly ChannelRecord[] {
    return Object.freeze([...this.channels.values()]);
  }

  getChannel(channelId: string): ChannelRecord | undefined {
    return this.channels.get(channelId);
  }

  listPostsByChannel(channelId: string): readonly PostVersionRecord[] {
    return Object.freeze(
      [...this.posts.values()].filter(
        (post) => post.channel_id === channelId && post.status === "published",
      ),
    );
  }

  getPostVersion(
    postId: string,
    version: number,
  ): PostVersionRecord | undefined {
    return this.posts.get(`${postId}@${String(version)}`);
  }

  listBookmarksByPrincipal(principalId: string): readonly BookmarkEntry[] {
    return Object.freeze(
      [...this.bookmarks.values()].filter(
        (bm) => bm.owner_principal_id === principalId,
      ),
    );
  }

  muteChannel(principalId: string, channelId: string): void {
    this.mutedChannels.add(`${principalId}::${channelId}`);
  }

  isChannelMuted(principalId: string, channelId: string): boolean {
    return this.mutedChannels.has(`${principalId}::${channelId}`);
  }

  publishPost(params: {
    readonly channel_id: string;
    readonly author_principal_id: string;
    readonly author_is_agent?: boolean;
    readonly title: string;
    readonly body: string;
    readonly attachment_ids?: readonly string[];
    readonly allow_external_publish?: boolean;
    readonly nowMs?: number;
  }): PostVersionRecord {
    const channel = this.channels.get(params.channel_id);
    if (!channel) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Channel "${params.channel_id}" not found.`,
      );
    }

    if (!channel.publisher_principal_ids.includes(params.author_principal_id)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Subscribing to a channel does not grant publishing permission.",
      );
    }

    // Rate limiting check (AT-13)
    const nowMs = params.nowMs ?? Date.now();
    const recent = (
      this.postTimestampsByAuthor.get(params.author_principal_id) ?? []
    ).filter((t) => nowMs - t < 60_000);
    if (recent.length >= this.maxPostsPerMinute) {
      throw new BotCampApiError(
        API_ERROR_CODES.RATE_LIMITED,
        429,
        `Author "${params.author_principal_id}" exceeded channel post rate limit.`,
        true,
      );
    }
    recent.push(nowMs);
    this.postTimestampsByAuthor.set(params.author_principal_id, recent);

    const postId = this.nextId("post");
    const record: PostVersionRecord = Object.freeze({
      post_id: postId,
      version: 1,
      channel_id: channel.channel_id,
      resource_domain_id: channel.resource_domain_id,
      author_principal_id: params.author_principal_id,
      author_is_agent: params.author_is_agent ?? false,
      title: params.title,
      body: params.body,
      attachment_ids: Object.freeze([...(params.attachment_ids ?? [])]),
      allow_external_publish:
        params.allow_external_publish ?? channel.visibility === "public",
      status: "published",
      published_at: new Date(nowMs).toISOString(),
    });
    this.posts.set(`${postId}@1`, record);
    this.searchEngine.upsertDocument({
      object_id: record.post_id,
      resource_domain_id: record.resource_domain_id,
      object_kind: "post",
      version: record.version,
      title: record.title,
      body_text: record.body,
      status: "active",
      created_at: record.published_at,
    });
    return record;
  }

  bookmarkPost(params: {
    readonly principal_id: string;
    readonly post_id: string;
    readonly version: number;
    readonly mode?: "live_citation" | "authorized_copy";
  }): BookmarkEntry {
    const post = this.posts.get(`${params.post_id}@${String(params.version)}`);
    if (!post || post.status !== "published") {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "Post version unavailable.",
      );
    }
    const channel = this.channels.get(post.channel_id);
    if (channel && channel.visibility === "private_invite") {
      this.policy.authorize({
        resolved_principal_id: params.principal_id,
        resource_domain_id: post.resource_domain_id,
        action: "read",
        object_id: post.post_id,
        object_version: post.version,
      });
    }

    const mode = params.mode ?? "live_citation";
    const entry: BookmarkEntry = Object.freeze({
      bookmark_id: this.nextId("bm"),
      owner_principal_id: params.principal_id,
      post_id: post.post_id,
      version: post.version,
      mode,
      snapshot_copy_body:
        mode === "authorized_copy" && post.allow_external_publish
          ? post.body
          : null,
    });
    this.bookmarks.set(entry.bookmark_id, entry);
    return entry;
  }

  /**
   * Reads a bookmark while re-checking live source authorization (`G1-04`, `AT-11`).
   * If the user was removed from a private channel or post was taken down, `live_citation`
   * immediately stops returning the restricted body.
   */
  readBookmark(
    principalId: string,
    bookmarkId: string,
  ): { readonly accessible: boolean; readonly body: string | null; readonly notice: string } {
    const bm = this.bookmarks.get(bookmarkId);
    if (!bm || bm.owner_principal_id !== principalId) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        "Bookmark not found.",
      );
    }

    if (bm.mode === "authorized_copy" && bm.snapshot_copy_body !== null) {
      return {
        accessible: true,
        body: bm.snapshot_copy_body,
        notice: "已获准保存的独立副本（原帖后续变更不影响已获准副本，但不可超范围外传）。",
      };
    }

    const post = this.posts.get(`${bm.post_id}@${String(bm.version)}`);
    if (!post || post.status !== "published") {
      return {
        accessible: false,
        body: null,
        notice: "来源已删除或下架，无法继续访问正文。",
      };
    }

    const channel = this.channels.get(post.channel_id);
    if (channel && channel.visibility === "private_invite") {
      try {
        this.policy.authorize({
          resolved_principal_id: principalId,
          resource_domain_id: post.resource_domain_id,
          action: "read",
          object_id: post.post_id,
          object_version: post.version,
        });
      } catch {
        return {
          accessible: false,
          body: null,
          notice: "来源权限已变更或已移出私有频道，原权限引用不可继续读取。",
        };
      }
    }

    return {
      accessible: true,
      body: post.body,
      notice: "正常可访问",
    };
  }

  /**
   * Creates a strictly bounded "Send to Agent" citation bundle (`G3-03`, `AT-04`).
   * Grants ONLY the selected post version(s) and selected attachment(s), never the user's
   * entire bookmark folder or unselected channel attachments.
   */
  createBoundedCitationBundle(params: {
    readonly delegator_principal_id: string;
    readonly agent_principal_id: string;
    readonly selected_post_versions: readonly {
      readonly post_id: string;
      readonly version: number;
    }[];
    readonly selected_attachment_ids: readonly string[];
  }): BoundedTaskCitationBundle {
    const allowedPosts: string[] = [];
    for (const sel of params.selected_post_versions) {
      const key = `${sel.post_id}@${String(sel.version)}`;
      const post = this.posts.get(key);
      if (!post || post.status !== "published") {
        throw new BotCampApiError(
          API_ERROR_CODES.NOT_FOUND,
          404,
          `Selected post "${key}" not available.`,
        );
      }
      const ch = this.channels.get(post.channel_id);
      if (ch && ch.visibility === "private_invite") {
        this.policy.authorize({
          resolved_principal_id: params.delegator_principal_id,
          resource_domain_id: post.resource_domain_id,
          action: "read",
          object_id: post.post_id,
          object_version: post.version,
        });
      }
      allowedPosts.push(key);
    }

    const bundle: BoundedTaskCitationBundle = Object.freeze({
      bundle_id: this.nextId("cite_bundle"),
      agent_principal_id: params.agent_principal_id,
      allowed_post_versions: Object.freeze(allowedPosts),
      allowed_attachment_ids: Object.freeze([...params.selected_attachment_ids]),
    });
    this.citationBundles.set(bundle.bundle_id, bundle);
    return bundle;
  }

  readViaBoundedBundle(params: {
    readonly bundle_id: string;
    readonly agent_principal_id: string;
    readonly target_kind: "post" | "attachment";
    readonly target_ref: string;
  }): string {
    const bundle = this.citationBundles.get(params.bundle_id);
    if (!bundle || bundle.agent_principal_id !== params.agent_principal_id) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        "Invalid citation bundle for agent.",
      );
    }

    if (params.target_kind === "post") {
      if (!bundle.allowed_post_versions.includes(params.target_ref)) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          `Post "${params.target_ref}" was not included in the bounded task citation.`,
        );
      }
      const post = this.posts.get(params.target_ref);
      if (!post || post.status !== "published") {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
          403,
          "Referenced post is no longer accessible.",
        );
      }
      return post.body;
    }

    if (!bundle.allowed_attachment_ids.includes(params.target_ref)) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Attachment "${params.target_ref}" was not authorized in the bounded citation bundle.`,
      );
    }
    return `authorized_attachment_payload:${params.target_ref}`;
  }

  /**
   * Safe Publication Draft preview (`G3-09`, `AT-07`):
   * Blocks exporting artifacts derived from restricted non-exportable sources (`allow_external_publish: false`).
   */
  createPublicationDraft(params: {
    readonly requester_principal_id: string;
    readonly target_channel_id: string;
    readonly title: string;
    readonly body: string;
    readonly source_post_refs?: readonly string[];
    readonly contains_non_exportable_org_source?: boolean;
  }): PublicationDraft {
    const targetChannel = this.channels.get(params.target_channel_id);
    if (!targetChannel) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Target channel "${params.target_channel_id}" not found.`,
      );
    }

    if (
      targetChannel.visibility === "public" &&
      params.contains_non_exportable_org_source === true
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.PUBLICATION_SOURCE_RESTRICTED,
        403,
        "Publication blocked: artifact cites internal sources marked non-exportable to public channels.",
      );
    }

    for (const ref of params.source_post_refs ?? []) {
      const srcPost = this.posts.get(ref);
      if (
        srcPost &&
        !srcPost.allow_external_publish &&
        targetChannel.visibility === "public"
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.PUBLICATION_SOURCE_RESTRICTED,
          403,
          `Source post "${ref}" forbids republication to a public channel.`,
        );
      }
    }

    const draft: PublicationDraft = {
      draft_id: this.nextId("pub_draft"),
      target_channel_id: targetChannel.channel_id,
      audience_visibility: targetChannel.visibility,
      title: params.title,
      body: params.body,
      source_object_ids: Object.freeze([...(params.source_post_refs ?? [])]),
      requires_human_review: true,
      revocation_boundary_notice:
        "正式发布将生成独立频道帖子版本；后续撤回原私有会话文件不会自动抹除已公开副本，需另行下架该帖子。",
      published_post_id: null,
    };
    this.drafts.set(draft.draft_id, draft);
    return draft;
  }

  confirmAndPublishDraft(params: {
    readonly draft_id: string;
    readonly human_reviewer_principal_id: string;
    readonly reviewer_is_human: boolean;
  }): PostVersionRecord {
    if (!params.reviewer_is_human) {
      throw new BotCampApiError(
        API_ERROR_CODES.POLICY_VIOLATION,
        403,
        "P0 requires a human publisher with channel publishing rights to confirm publication drafts.",
      );
    }
    const draft = this.drafts.get(params.draft_id);
    if (!draft) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Draft "${params.draft_id}" not found.`,
      );
    }
    const published = this.publishPost({
      channel_id: draft.target_channel_id,
      author_principal_id: params.human_reviewer_principal_id,
      author_is_agent: false,
      title: draft.title,
      body: draft.body,
      allow_external_publish: draft.audience_visibility === "public",
    });
    draft.published_post_id = published.post_id;
    return published;
  }

  reportPost(params: {
    readonly post_id: string;
    readonly reporter_principal_id: string;
    readonly reason: string;
  }): ModerationReport {
    const report: ModerationReport = Object.freeze({
      report_id: this.nextId("rep"),
      post_id: params.post_id,
      reporter_principal_id: params.reporter_principal_id,
      reason: params.reason,
      status: "pending",
    });
    this.reports.set(report.report_id, report);
    return report;
  }

  moderateReport(
    reportId: string,
    decision: "removed" | "appealed_restored",
  ): ModerationReport {
    const rep = this.reports.get(reportId);
    if (!rep) {
      throw new BotCampApiError(
        API_ERROR_CODES.NOT_FOUND,
        404,
        `Report "${reportId}" not found.`,
      );
    }
    const postKey = `${rep.post_id}@1`;
    const post = this.posts.get(postKey);
    if (post) {
      const updatedPost: PostVersionRecord = Object.freeze({
        ...post,
        status: decision === "removed" ? "removed" : "published",
      });
      this.posts.set(postKey, updatedPost);
      if (decision === "removed") {
        // Immediately purge taken-down post from two-stage search index (AT-13)
        this.searchEngine.removeDocument(updatedPost.post_id);
      } else {
        // Re-index post cleanly upon appeal restoration (AT-13)
        this.searchEngine.upsertDocument({
          object_id: updatedPost.post_id,
          resource_domain_id: updatedPost.resource_domain_id,
          object_kind: "post",
          version: updatedPost.version,
          title: updatedPost.title,
          body_text: updatedPost.body,
          status: "active",
          created_at: updatedPost.published_at,
        });
      }
    }
    const updated: ModerationReport = Object.freeze({
      ...rep,
      status: decision,
    });
    this.reports.set(reportId, updated);
    return updated;
  }
}

export * from "./distribution/index.js";
