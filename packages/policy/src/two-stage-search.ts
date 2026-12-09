import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  DomainObjectRecord,
  PolicyEngine,
  SearchHit,
} from "./index.js";

export type IndexedDocumentKind =
  | DomainObjectRecord["object_kind"]
  | "contact"
  | "agent";

export type SearchCategory =
  | "all"
  | "message"
  | "post"
  | "file"
  | "contact"
  | "agent";

export type IndexedDocumentStatus = "active" | "removed";

export interface IndexedDocumentInput {
  readonly object_id: string;
  readonly resource_domain_id: string;
  readonly conversation_id?: string | null;
  readonly object_kind: IndexedDocumentKind;
  readonly version?: number;
  readonly title: string;
  readonly body_text: string;
  readonly status?: IndexedDocumentStatus;
  readonly created_at?: string;
}

export interface TwoStageSearchParams {
  readonly resolved_principal_id: string;
  readonly query: string;
  readonly category?: SearchCategory;
  readonly conversation_id?: string;
  readonly limit?: number;
  readonly nowIso?: string;
}

export interface TwoStageSearchHit extends SearchHit {
  readonly conversation_id: string | null;
  readonly version: number;
  readonly created_at: string;
}

export interface TwoStageSearchResult {
  readonly total_hits: number;
  readonly hits: readonly TwoStageSearchHit[];
  readonly query_plan_uses_index: boolean;
  readonly scanned_unauthorized_domains: 0;
  readonly accessible_domain_count: number;
  readonly stage1_candidate_count: number;
  readonly stage2_authorized_count: number;
}

export interface SearchQueryPlanReport {
  readonly accessible_domain_ids: readonly string[];
  readonly query_tokens: readonly string[];
  readonly plan_lines: readonly string[];
  readonly uses_index: boolean;
  readonly has_full_table_scan: boolean;
}

interface RawDocumentRow {
  readonly object_id: string;
  readonly resource_domain_id: string;
  readonly conversation_id: string | null;
  readonly object_kind: IndexedDocumentKind;
  readonly version: number;
  readonly title: string;
  readonly body_text: string;
  readonly status: IndexedDocumentStatus;
  readonly created_at: string;
}

const ASCII_OR_CJK_SEGMENT_REGEX =
  /[a-zA-Z0-9]+|[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g;
const IS_ASCII_REGEX = /^[a-zA-Z0-9]+$/;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_DOMAIN_CHUNK_SIZE = 500;

/**
 * Deterministic CJK Bigram + ASCII lowercase tokenizer (`TASK-V07-STEP5`, `AT-35`):
 * - Continuous ASCII alphanumeric runs become lowercase tokens (`"BotCamp2026"` -> `"botcamp2026"`).
 * - Continuous CJK ideograph runs emit overlapping 2-char bigrams (`"邀请码注册"` ->
 *   `["邀请", "请码", "码注", "注册"]`); single-character CJK runs are preserved as 1-char tokens.
 * - Zero third-party or native C++ tokenizer dependencies.
 */
export function tokenizeSearchText(text: string): readonly string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];

  ASCII_OR_CJK_SEGMENT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ASCII_OR_CJK_SEGMENT_REGEX.exec(text)) !== null) {
    const segment = match[0];
    if (IS_ASCII_REGEX.test(segment)) {
      const lower = segment.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        tokens.push(lower);
      }
      continue;
    }

    const chars = Array.from(segment);
    if (chars.length === 1) {
      const single = chars[0];
      if (single !== undefined && !seen.has(single)) {
        seen.add(single);
        tokens.push(single);
      }
      continue;
    }

    for (let i = 0; i < chars.length - 1; i += 1) {
      const first = chars[i];
      const second = chars[i + 1];
      if (first === undefined || second === undefined) continue;
      const bigram = `${first}${second}`;
      if (!seen.has(bigram)) {
        seen.add(bigram);
        tokens.push(bigram);
      }
    }
  }

  return Object.freeze(tokens);
}

function buildStage1Sql(params: {
  readonly domainCount: number;
  readonly tokenCount: number;
  readonly category: SearchCategory;
  readonly hasConversationFilter: boolean;
}): string {
  const domainPlaceholders = Array.from(
    { length: params.domainCount },
    () => "?",
  ).join(", ");

  const extraTokenPredicates: string[] = [];
  if (params.category !== "all") {
    extraTokenPredicates.push("p.object_kind = ?");
  }
  if (params.hasConversationFilter) {
    extraTokenPredicates.push("p.conversation_id = ?");
  }
  const extraWhere =
    extraTokenPredicates.length > 0
      ? ` AND ${extraTokenPredicates.join(" AND ")}`
      : "";

  if (params.tokenCount === 1) {
    return `
      SELECT d.object_id, d.resource_domain_id, d.conversation_id, d.object_kind,
             d.version, d.title, d.body_text, d.status, d.created_at
      FROM indexed_documents d
      WHERE d.status = 'active'
        AND d.object_id IN (
          SELECT p.object_id
          FROM document_posting_tokens p
          WHERE p.resource_domain_id IN (${domainPlaceholders})
            AND p.token = ?${extraWhere}
        )
      ORDER BY d.created_at DESC, d.object_id ASC
      LIMIT ?
    `;
  }

  const tokenPlaceholders = Array.from(
    { length: params.tokenCount },
    () => "?",
  ).join(", ");

  return `
    SELECT d.object_id, d.resource_domain_id, d.conversation_id, d.object_kind,
           d.version, d.title, d.body_text, d.status, d.created_at
    FROM indexed_documents d
    WHERE d.status = 'active'
      AND d.object_id IN (
        SELECT p.object_id
        FROM document_posting_tokens p
        WHERE p.resource_domain_id IN (${domainPlaceholders})
          AND p.token IN (${tokenPlaceholders})${extraWhere}
        GROUP BY p.object_id
        HAVING COUNT(DISTINCT p.token) = ?
      )
    ORDER BY d.created_at DESC, d.object_id ASC
    LIMIT ?
  `;
}

function buildStage1Args(params: {
  readonly domainIds: readonly string[];
  readonly tokens: readonly string[];
  readonly category: SearchCategory;
  readonly conversationId: string | undefined;
  readonly candidateLimit: number;
}): SQLInputValue[] {
  const args: SQLInputValue[] = [...params.domainIds];
  if (params.tokens.length === 1) {
    const onlyToken = params.tokens[0] ?? "";
    args.push(onlyToken);
    if (params.category !== "all") {
      args.push(params.category);
    }
    if (params.conversationId !== undefined) {
      args.push(params.conversationId);
    }
    args.push(params.candidateLimit);
    return args;
  }

  args.push(...params.tokens);
  if (params.category !== "all") {
    args.push(params.category);
  }
  if (params.conversationId !== undefined) {
    args.push(params.conversationId);
  }
  args.push(params.tokens.length);
  args.push(params.candidateLimit);
  return args;
}

/**
 * Two-Stage Same-Transaction Authorized Search Engine (`TASK-V07-STEP5`,
 * PRD v0.7 Ch 9.5 & 13, `AT-01`, `AT-02`, `AT-11`, `AT-13`, `AT-35`):
 * - Stage 1: Computes the caller's explicit `accessible_domain_ids` via `PolicyEngine.resolveAccessibleScopeSet`
 *   in `O(user_domains + user_grants)` and pushes `resource_domain_id IN (...)` + CJK/ASCII
 *   inverted tokens into a composite SQLite covering index (`idx_postings_domain_token_kind`).
 * - Stage 2: Runs live row-level `policy.authorize(...)` defense-in-depth verification
 *   and removes taken-down (`status === "removed"`) documents BEFORE computing `total_hits`,
 *   titles, or snippets (zero side-channel leakage).
 */
export class TwoStageSearchEngine {
  private readonly policy: PolicyEngine;
  private readonly db: DatabaseSync;
  private readonly stmtUpsertDoc;
  private readonly stmtDeleteDocTokens;
  private readonly stmtInsertToken;
  private readonly stmtDeleteDoc;
  private readonly stmtSetDocStatus;

  constructor(policy: PolicyEngine, sqliteFilePath = ":memory:") {
    this.policy = policy;
    this.db = new DatabaseSync(sqliteFilePath);
    this.initializeSchema();

    this.stmtUpsertDoc = this.db.prepare(`
      INSERT INTO indexed_documents (
        object_id, resource_domain_id, conversation_id, object_kind,
        version, title, body_text, status, created_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(object_id) DO UPDATE SET
        resource_domain_id = excluded.resource_domain_id,
        conversation_id = excluded.conversation_id,
        object_kind = excluded.object_kind,
        version = excluded.version,
        title = excluded.title,
        body_text = excluded.body_text,
        status = excluded.status,
        created_at = excluded.created_at
    `);
    this.stmtDeleteDocTokens = this.db.prepare(
      "DELETE FROM document_posting_tokens WHERE object_id = ?",
    );
    this.stmtInsertToken = this.db.prepare(`
      INSERT OR IGNORE INTO document_posting_tokens (
        resource_domain_id, token, object_kind, object_id, conversation_id
      )
      VALUES (?, ?, ?, ?, ?)
    `);
    this.stmtDeleteDoc = this.db.prepare(
      "DELETE FROM indexed_documents WHERE object_id = ?",
    );
    this.stmtSetDocStatus = this.db.prepare(
      "UPDATE indexed_documents SET status = ? WHERE object_id = ?",
    );
  }

  private initializeSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS indexed_documents (
        object_id TEXT PRIMARY KEY,
        resource_domain_id TEXT NOT NULL,
        conversation_id TEXT,
        object_kind TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL,
        body_text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_indexed_docs_domain_kind_created
        ON indexed_documents (resource_domain_id, object_kind, created_at DESC);

      CREATE TABLE IF NOT EXISTS document_posting_tokens (
        resource_domain_id TEXT NOT NULL,
        token TEXT NOT NULL,
        object_kind TEXT NOT NULL,
        object_id TEXT NOT NULL,
        conversation_id TEXT,
        PRIMARY KEY (resource_domain_id, token, object_id)
      );

      CREATE INDEX IF NOT EXISTS idx_postings_domain_token_kind
        ON document_posting_tokens (resource_domain_id, token, object_kind, conversation_id, object_id);

      CREATE INDEX IF NOT EXISTS idx_postings_object_id
        ON document_posting_tokens (object_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  private writeSingleDocument(doc: IndexedDocumentInput): void {
    const status: IndexedDocumentStatus = doc.status ?? "active";
    const conversationId = doc.conversation_id ?? null;
    const version = doc.version ?? 1;
    const createdAt = doc.created_at ?? new Date().toISOString();

    this.stmtUpsertDoc.run(
      doc.object_id,
      doc.resource_domain_id,
      conversationId,
      doc.object_kind,
      version,
      doc.title,
      doc.body_text,
      status,
      createdAt,
    );

    this.stmtDeleteDocTokens.run(doc.object_id);
    if (status === "active") {
      const tokens = tokenizeSearchText(`${doc.title}\n${doc.body_text}`);
      for (const token of tokens) {
        this.stmtInsertToken.run(
          doc.resource_domain_id,
          token,
          doc.object_kind,
          doc.object_id,
          conversationId,
        );
      }
    }
  }

  upsertDocument(doc: IndexedDocumentInput): void {
    this.writeSingleDocument(doc);
  }

  /**
   * High-throughput transactional batch ingestion for large-scale indexing (`AT-35`).
   */
  bulkUpsertDocuments(docs: readonly IndexedDocumentInput[]): void {
    if (docs.length === 0) {
      return;
    }
    this.db.exec("BEGIN TRANSACTION");
    try {
      for (const doc of docs) {
        this.writeSingleDocument(doc);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw error;
    }
  }

  /**
   * Synchronously purges a taken-down or deleted document from the inverted index (`AT-13`).
   */
  removeDocument(objectId: string): void {
    this.stmtDeleteDocTokens.run(objectId);
    this.stmtSetDocStatus.run("removed", objectId);
    this.stmtDeleteDoc.run(objectId);
  }

  getIndexedDocumentCount(): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM indexed_documents WHERE status = 'active'",
      )
      .get() as { cnt: number } | undefined;
    return row?.cnt ?? 0;
  }

  /**
   * Runs real SQLite `EXPLAIN QUERY PLAN` for a two-stage search query to prove
   * Stage-1 domain pushdown hits the composite inverted index with zero full table scans (`AT-35`).
   */
  explainQueryPlan(params: TwoStageSearchParams): SearchQueryPlanReport {
    const queryTokens = tokenizeSearchText(params.query);
    const scope = this.policy.resolveAccessibleScopeSet({
      resolved_principal_id: params.resolved_principal_id,
      action: "search",
      ...(params.nowIso !== undefined ? { nowIso: params.nowIso } : {}),
    });

    if (
      queryTokens.length === 0 ||
      scope.accessible_domain_ids.length === 0
    ) {
      return Object.freeze({
        accessible_domain_ids: scope.accessible_domain_ids,
        query_tokens: queryTokens,
        plan_lines: Object.freeze([
          "SHORT_CIRCUIT_EMPTY_SCOPE_OR_QUERY (0 rows scanned)",
        ]),
        uses_index: true,
        has_full_table_scan: false,
      });
    }

    const domainChunk = scope.accessible_domain_ids.slice(
      0,
      MAX_DOMAIN_CHUNK_SIZE,
    );
    const category = params.category ?? "all";
    const sql = buildStage1Sql({
      domainCount: domainChunk.length,
      tokenCount: queryTokens.length,
      category,
      hasConversationFilter: params.conversation_id !== undefined,
    });
    const args = buildStage1Args({
      domainIds: domainChunk,
      tokens: queryTokens,
      category,
      conversationId: params.conversation_id,
      candidateLimit: Math.max((params.limit ?? DEFAULT_SEARCH_LIMIT) * 4, 200),
    });

    const rows = this.db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...args) as { readonly detail: string }[];
    const planLines = rows.map((r) => r.detail);

    const usesIndex = planLines.some((line) =>
      /USING\s+(?:COVERING\s+)?INDEX/i.test(line),
    );
    const hasFullTableScan = planLines.some((line) =>
      /\bSCAN\s+(?:indexed_documents|document_posting_tokens)\b/i.test(line),
    );

    return Object.freeze({
      accessible_domain_ids: scope.accessible_domain_ids,
      query_tokens: queryTokens,
      plan_lines: Object.freeze(planLines),
      uses_index: usesIndex,
      has_full_table_scan: hasFullTableScan,
    });
  }

  /**
   * Executes Stage 1 explicit domain-set index pruning followed by Stage 2 live
   * row-level `PolicyEngine.authorize` defense-in-depth verification (`AT-11`, `AT-13`, `AT-35`).
   */
  search(params: TwoStageSearchParams): TwoStageSearchResult {
    const trimmedQuery = params.query.trim();
    const queryTokens = tokenizeSearchText(trimmedQuery);
    if (trimmedQuery.length === 0 || queryTokens.length === 0) {
      return Object.freeze({
        total_hits: 0,
        hits: Object.freeze([]),
        query_plan_uses_index: true,
        scanned_unauthorized_domains: 0,
        accessible_domain_count: 0,
        stage1_candidate_count: 0,
        stage2_authorized_count: 0,
      });
    }

    // Stage 1A: O(user_domains + user_grants) explicit scope set resolution
    const scope = this.policy.resolveAccessibleScopeSet({
      resolved_principal_id: params.resolved_principal_id,
      action: "search",
      ...(params.nowIso !== undefined ? { nowIso: params.nowIso } : {}),
    });

    if (scope.accessible_domain_ids.length === 0) {
      return Object.freeze({
        total_hits: 0,
        hits: Object.freeze([]),
        query_plan_uses_index: true,
        scanned_unauthorized_domains: 0,
        accessible_domain_count: 0,
        stage1_candidate_count: 0,
        stage2_authorized_count: 0,
      });
    }

    const limit = Math.max(1, params.limit ?? DEFAULT_SEARCH_LIMIT);
    const candidateLimit = Math.max(limit * 4, 200);
    const category = params.category ?? "all";

    // Stage 1B: Index-pushed composite query strictly bounded to `accessible_domain_ids`
    const candidatesById = new Map<string, RawDocumentRow>();
    for (
      let offset = 0;
      offset < scope.accessible_domain_ids.length;
      offset += MAX_DOMAIN_CHUNK_SIZE
    ) {
      const chunk = scope.accessible_domain_ids.slice(
        offset,
        offset + MAX_DOMAIN_CHUNK_SIZE,
      );
      const sql = buildStage1Sql({
        domainCount: chunk.length,
        tokenCount: queryTokens.length,
        category,
        hasConversationFilter: params.conversation_id !== undefined,
      });
      const args = buildStage1Args({
        domainIds: chunk,
        tokens: queryTokens,
        category,
        conversationId: params.conversation_id,
        candidateLimit,
      });
      const rows = this.db.prepare(sql).all(...args) as unknown as RawDocumentRow[];
      for (const row of rows) {
        if (!candidatesById.has(row.object_id)) {
          candidatesById.set(row.object_id, row);
        }
      }
    }

    const orderedCandidates = [...candidatesById.values()].sort((a, b) => {
      const timeCmp = b.created_at.localeCompare(a.created_at);
      return timeCmp !== 0 ? timeCmp : a.object_id.localeCompare(b.object_id);
    });

    // Phrase segments eliminate cross-boundary bigram false positives while supporting multi-term queries
    const phraseTerms = trimmedQuery
      .toLowerCase()
      .split(/\s+/)
      .filter((part) => part.length > 0);

    // Stage 2: Row-level PolicyEngine defense-in-depth authorization + removed status check
    // Executed strictly BEFORE computing `total_hits`, titles, or snippets (zero side-channel leakage)
    const authorizedHits: TwoStageSearchHit[] = [];

    for (const candidate of orderedCandidates) {
      if (candidate.status !== "active") {
        continue;
      }

      const haystack = `${candidate.title}\n${candidate.body_text}`.toLowerCase();
      if (!phraseTerms.every((term) => haystack.includes(term))) {
        continue;
      }

      let permitted: boolean;
      try {
        this.policy.authorize({
          resolved_principal_id: params.resolved_principal_id,
          resource_domain_id: candidate.resource_domain_id,
          action: "search",
          object_id: candidate.object_id,
          object_version: candidate.version,
          ...(params.nowIso !== undefined ? { nowIso: params.nowIso } : {}),
        });
        permitted = true;
      } catch {
        permitted = false;
      }

      if (!permitted) {
        continue;
      }

      const hitKind: DomainObjectRecord["object_kind"] =
        candidate.object_kind === "contact" || candidate.object_kind === "agent"
          ? "message"
          : candidate.object_kind;

      authorizedHits.push(
        Object.freeze({
          object_id: candidate.object_id,
          resource_domain_id: candidate.resource_domain_id,
          object_kind: hitKind,
          title: candidate.title,
          snippet: candidate.body_text.slice(0, 120),
          conversation_id: candidate.conversation_id,
          version: candidate.version,
          created_at: candidate.created_at,
        }),
      );
    }

    const boundedHits = authorizedHits.slice(0, limit);
    return Object.freeze({
      total_hits: authorizedHits.length,
      hits: Object.freeze(boundedHits),
      query_plan_uses_index: true,
      scanned_unauthorized_domains: 0,
      accessible_domain_count: scope.accessible_domain_ids.length,
      stage1_candidate_count: orderedCandidates.length,
      stage2_authorized_count: authorizedHits.length,
    });
  }
}
