import { describe, expect, it } from "vitest";
import { BotCampApiError } from "@botcamp/contracts";
import {
  POLICY_PACKAGE,
  PolicyEngine,
  RlsConnectionPoolGuard,
  evaluateDirectDelegationPolicy,
  type RlsSqlConnection,
} from "../src/index.js";

class MockPoolConnection implements RlsSqlConnection {
  readonly connectionId: string;
  readonly executedStatements: string[] = [];
  private settings = new Map<string, string>();

  constructor(connectionId: string) {
    this.connectionId = connectionId;
  }

  async executeSql(sql: string, params?: readonly string[]): Promise<void> {
    await Promise.resolve();
    this.executedStatements.push(sql);
    if (sql === "RESET ALL") {
      this.settings.clear();
      return;
    }
    if (sql.includes("set_config('app.principal_id'") && params?.[0]) {
      this.settings.set("app.principal_id", params[0]);
    }
  }

  getSessionSetting(key: string): string | null {
    return this.settings.get(key) ?? null;
  }
}

describe("@botcamp/policy multi-ResourceDomain isolation & RLS pool guard (G0-03)", () => {
  it("exposes frozen node package boundary", () => {
    expect(POLICY_PACKAGE.name).toBe("@botcamp/policy");
    expect(POLICY_PACKAGE.contractLifecycle).toBe("frozen");
  });

  it("enforces 0% unauthorized bypass across cross-org friends, same-handle principals, agent impersonation, and client org_id spoofing (AT-02, AT-11)", () => {
    const engine = new PolicyEngine();

    engine.registerOrganization({
      organization_id: "org_a",
      display_name: "Org A (Locked Down)",
      allow_external_collaboration: false,
      allow_external_models: false,
    });
    engine.registerOrganization({
      organization_id: "org_b",
      display_name: "Org B",
      allow_external_collaboration: true,
      allow_external_models: true,
    });

    // U1 in Org-A, U2 in Org-B (with identical display handle "alice"!), Agent-A1 managed by Org-A
    engine.registerPrincipal({
      principal_id: "pr_u1_org_a",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_1",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    engine.registerPrincipal({
      principal_id: "pr_u2_org_b_same_handle",
      principal_kind: "human",
      handle: "alice",
      account_id: "acc_2",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    engine.registerPrincipal({
      principal_id: "pr_agent_org_a",
      principal_kind: "agent",
      handle: "knight-bot",
      account_id: null,
      owner_principal_id: "pr_u1_org_a",
      managed_organization_id: "org_a",
    });

    engine.addOrganizationMember("org_a", "pr_u1_org_a");
    engine.addOrganizationMember("org_b", "pr_u2_org_b_same_handle");

    engine.registerResourceDomain({
      resource_domain_id: "dom_org_a",
      domain_kind: "organization",
      owner_principal_id: null,
      organization_id: "org_a",
    });
    engine.registerResourceDomain({
      resource_domain_id: "dom_shared_dm_u1_u2",
      domain_kind: "shared_conversation",
      owner_principal_id: null,
      organization_id: null,
    });
    engine.addSharedConversationMember("dom_shared_dm_u1_u2", "pr_u1_org_a");
    engine.addSharedConversationMember(
      "dom_shared_dm_u1_u2",
      "pr_u2_org_b_same_handle",
    );

    // 1. Friends across Org-A and Org-B CAN chat in their independent shared conversation (AT-02)
    expect(
      engine.authorize({
        resolved_principal_id: "pr_u1_org_a",
        resource_domain_id: "dom_shared_dm_u1_u2",
        action: "write",
      }).principal_id,
    ).toBe("pr_u1_org_a");

    // 2. U2 (same handle "alice" + spoofing untrusted_client_org_id = "org_a") CANNOT read Org-A domain
    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_u2_org_b_same_handle",
        untrusted_client_org_id: "org_a",
        resource_domain_id: "dom_org_a",
        action: "read",
      }),
    ).toThrow(BotCampApiError);

    // 3. U1 CANNOT invite/share Org-A resources to external friend U2 because Org-A forbids external collaboration
    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_u1_org_a",
        resource_domain_id: "dom_org_a",
        action: "invite_external",
        target_collaborator_principal_id: "pr_u2_org_b_same_handle",
      }),
    ).toThrow(/forbids external sharing/);

    // 4. Org-A managed agent CANNOT be brought into external shared DM
    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_agent_org_a",
        resource_domain_id: "dom_shared_dm_u1_u2",
        action: "read",
      }),
    ).toThrow(/cannot act outside organization/);

    // 5. Agent principal CANNOT impersonate human principal or approve human-only decisions
    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_agent_org_a",
        asserted_principal_kind: "human",
        resource_domain_id: "dom_org_a",
        action: "read",
      }),
    ).toThrow(/cannot impersonate/);

    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_agent_org_a",
        resource_domain_id: "dom_org_a",
        action: "approve_human",
      }),
    ).toThrow(/cannot approve human-gated/);
  });

  it("filters search BEFORE computing hit counts/titles and blocks access immediately upon Grant revocation (AT-04, AT-11)", () => {
    const engine = new PolicyEngine();
    engine.registerPrincipal({
      principal_id: "pr_owner",
      principal_kind: "human",
      handle: "owner",
      account_id: "acc_owner",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    engine.registerPrincipal({
      principal_id: "pr_guest",
      principal_kind: "human",
      handle: "guest",
      account_id: "acc_guest",
      owner_principal_id: null,
      managed_organization_id: null,
    });
    engine.registerResourceDomain({
      resource_domain_id: "dom_vault",
      domain_kind: "personal",
      owner_principal_id: "pr_owner",
      organization_id: null,
    });

    engine.putDomainObject({
      object_id: "doc_top_secret",
      resource_domain_id: "dom_vault",
      object_kind: "file",
      version: 1,
      title: "Project-Obsidian-Blueprint.pdf",
      body_text: "RareKeywordX99 confidential specification",
      allow_external_publish: false,
    });

    // Unauthorized guest sees 0 hits and zero filename leakage
    const unauthorizedSearch = engine.searchAuthorizedObjects({
      resolved_principal_id: "pr_guest",
      query: "RareKeywordX99",
    });
    expect(unauthorizedSearch.total_hits).toBe(0);
    expect(unauthorizedSearch.hits).toEqual([]);

    // Issue scoped grant -> search succeeds
    engine.issueGrant({
      grant_id: "gr_doc_1",
      resource_domain_id: "dom_vault",
      grantee_principal_id: "pr_guest",
      target_object_id: "doc_top_secret",
      target_version: 1,
      allowed_actions: ["read", "search", "download"],
      expires_at: null,
      revoked_at: null,
    });
    expect(
      engine.searchAuthorizedObjects({
        resolved_principal_id: "pr_guest",
        query: "RareKeywordX99",
      }).total_hits,
    ).toBe(1);

    // Revoke grant -> search & download immediately blocked
    engine.revokeGrant("gr_doc_1");
    expect(
      engine.searchAuthorizedObjects({
        resolved_principal_id: "pr_guest",
        query: "RareKeywordX99",
      }).total_hits,
    ).toBe(0);
    expect(() =>
      engine.authorize({
        resolved_principal_id: "pr_guest",
        resource_domain_id: "dom_vault",
        action: "download",
        object_id: "doc_top_secret",
        object_version: 1,
      }),
    ).toThrow(BotCampApiError);
  });

  it("resets PostgreSQL RLS session settings across pooled connection reuse even on transaction failure (G0-03)", async () => {
    const rawConn = new MockPoolConnection("conn_1");
    const guard = new RlsConnectionPoolGuard([rawConn]);

    await expect(
      guard.withPrincipalTransaction("pr_org_a_admin", async (conn) => {
        expect(conn.getSessionSetting("app.principal_id")).toBe(
          "pr_org_a_admin",
        );
        throw new Error("Simulated query error mid-transaction");
      }),
    ).rejects.toThrow("Simulated query error");

    // Connection returned to pool MUST have cleared `app.principal_id` via RESET ALL
    expect(rawConn.getSessionSetting("app.principal_id")).toBeNull();

    const observed = await guard.withPrincipalTransaction(
      "pr_org_b_member",
      async (conn) => conn.getSessionSetting("app.principal_id"),
    );
    expect(observed).toBe("pr_org_b_member");
    expect(rawConn.getSessionSetting("app.principal_id")).toBeNull();
  });

  it("evaluates server-side low-impact delegation policy and blocks prompt-injected post/casual chat triggers (AT-12)", () => {
    expect(
      evaluateDirectDelegationPolicy({
        sender_has_delegate_grant: true,
        explicitly_addressed_to_agent: true,
        source_kind: "external_post_citation",
        requests_new_directory_scope: false,
        exceeds_budget_limit: false,
        triggers_external_publication: false,
      }).decision,
    ).toBe("deny");

    expect(
      evaluateDirectDelegationPolicy({
        sender_has_delegate_grant: true,
        explicitly_addressed_to_agent: true,
        source_kind: "direct_user_message",
        requests_new_directory_scope: true,
        exceeds_budget_limit: false,
        triggers_external_publication: false,
      }).decision,
    ).toBe("require_platform_approval");
  });
});
