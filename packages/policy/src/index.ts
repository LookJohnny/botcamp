import {
  API_ERROR_CODES,
  BotCampApiError,
  definePackageBoundary,
} from "@botcamp/contracts";

export {
  TwoStageSearchEngine,
  tokenizeSearchText,
  type IndexedDocumentInput,
  type IndexedDocumentKind,
  type IndexedDocumentStatus,
  type SearchCategory,
  type SearchQueryPlanReport,
  type TwoStageSearchHit,
  type TwoStageSearchParams,
  type TwoStageSearchResult,
} from "./two-stage-search.js";

export {
  ScopedDataPlaneAuthorizer,
  normalizeSafeUploadRelativePath,
  type AuthorizeArtifactUploadInput,
  type AuthorizeCitationFetchInput,
  type AuthorizedArtifactUploadResult,
  type AuthorizedCitationFetchResult,
  type DeviceControlOperation,
  type IssueDeviceControlCredentialInput,
  type IssuedDeviceControlCredential,
  type IssuedTaskScopedGrant,
  type MintTaskScopedGrantInput,
  type VerifiedTaskScopedGrantContext,
} from "./scoped-data-plane.js";

import {
  TwoStageSearchEngine,
  type SearchCategory,
  type TwoStageSearchResult,
} from "./two-stage-search.js";

export const POLICY_PACKAGE = definePackageBoundary({
  name: "@botcamp/policy",
  layer: "package",
  runtimeTarget: "node",
  contractLifecycle: "frozen",
  responsibility:
    "Server-side Principal, ResourceDomain, Organization, Grant authorization, pre-search filtering, RLS pool context guard, and delegation policy.",
});

export type PrincipalKind = "human" | "agent";

export interface PrincipalRecord {
  readonly principal_id: string;
  readonly principal_kind: PrincipalKind;
  readonly handle: string;
  readonly account_id: string | null;
  readonly owner_principal_id: string | null;
  readonly managed_organization_id: string | null;
}

export interface OrganizationRecord {
  readonly organization_id: string;
  readonly display_name: string;
  readonly allow_external_collaboration: boolean;
  readonly allow_external_models: boolean;
}

export type ResourceDomainKind =
  | "personal"
  | "organization"
  | "shared_conversation";

export interface ResourceDomainRecord {
  readonly resource_domain_id: string;
  readonly domain_kind: ResourceDomainKind;
  readonly owner_principal_id: string | null;
  readonly organization_id: string | null;
  readonly is_public?: boolean;
}

export interface AccessibleScopeSet {
  readonly principal_id: string;
  readonly accessible_domain_ids: readonly string[];
  readonly full_domain_ids: ReadonlySet<string>;
  readonly object_grants_by_domain: ReadonlyMap<string, ReadonlySet<string>>;
}

export type PolicyAction =
  | "read"
  | "write"
  | "search"
  | "download"
  | "delegate"
  | "approve_human"
  | "invite_external"
  | "publish_external";

export interface GrantRecord {
  readonly grant_id: string;
  readonly resource_domain_id: string;
  readonly grantee_principal_id: string;
  readonly target_object_id: string;
  readonly target_version: number | null;
  readonly allowed_actions: readonly PolicyAction[];
  readonly expires_at: string | null;
  readonly revoked_at: string | null;
}

export interface DomainObjectRecord {
  readonly object_id: string;
  readonly resource_domain_id: string;
  readonly object_kind: "message" | "post" | "file" | "artifact" | "portrait";
  readonly version: number;
  readonly title: string;
  readonly body_text: string;
  readonly allow_external_publish: boolean;
}

export interface PublicProfileRecord {
  readonly principal_id: string;
  readonly resource_domain_id: string;
  readonly display_name: string;
  readonly explicitly_published: boolean;
  readonly deployment_origin: "local_instance" | "external_saas";
}

export interface AuthorizationRequest {
  readonly resolved_principal_id: string;
  readonly asserted_principal_kind?: PrincipalKind;
  readonly untrusted_client_org_id?: string;
  readonly resource_domain_id: string;
  readonly action: PolicyAction;
  readonly object_id?: string;
  readonly object_version?: number;
  readonly target_collaborator_principal_id?: string;
  readonly nowIso?: string;
}

export interface SearchHit {
  readonly object_id: string;
  readonly resource_domain_id: string;
  readonly object_kind: DomainObjectRecord["object_kind"];
  readonly title: string;
  readonly snippet: string;
}

export interface SearchResponse {
  readonly total_hits: number;
  readonly hits: readonly SearchHit[];
}

export interface DirectDelegationEvaluationInput {
  readonly sender_has_delegate_grant: boolean;
  readonly explicitly_addressed_to_agent: boolean;
  readonly source_kind:
    | "direct_user_message"
    | "group_casual_chat"
    | "external_post_citation"
    | "agent_self_suggestion";
  readonly requests_new_directory_scope: boolean;
  readonly exceeds_budget_limit: boolean;
  readonly triggers_external_publication: boolean;
}

export interface DirectDelegationDecision {
  readonly decision: "auto_execute" | "require_platform_approval" | "deny";
  readonly reason: string;
}

/**
 * Multi-ResourceDomain Authorization & Governance Engine (G0-03, AT-02, AT-04, AT-11).
 * Never trusts client-supplied `org_id` or `handle` equality; evaluates Principal +
 * ResourceDomain + Organization Membership + explicit scoped Grants.
 */
export class PolicyEngine {
  readonly searchEngine: TwoStageSearchEngine;
  private readonly principals = new Map<string, PrincipalRecord>();
  private readonly organizations = new Map<string, OrganizationRecord>();
  private readonly orgMembers = new Map<string, Set<string>>();
  private readonly orgsByPrincipal = new Map<string, Set<string>>();
  private readonly domains = new Map<string, ResourceDomainRecord>();
  private readonly personalDomainsByOwner = new Map<string, Set<string>>();
  private readonly orgDomainsByOrg = new Map<string, Set<string>>();
  private readonly publicDomainIds = new Set<string>();
  private readonly conversationMembers = new Map<string, Set<string>>();
  private readonly sharedDomainsByPrincipal = new Map<string, Set<string>>();
  private readonly grants = new Map<string, GrantRecord>();
  private readonly grantsByGrantee = new Map<string, Map<string, GrantRecord>>();
  private readonly objects = new Map<string, DomainObjectRecord>();
  private readonly profiles = new Map<string, PublicProfileRecord>();
  private readonly blockedPairs = new Set<string>();
  private readonly grantRevocationListeners = new Set<
    (grant: GrantRecord) => void
  >();

  constructor() {
    this.searchEngine = new TwoStageSearchEngine(this);
  }

  onGrantRevoked(listener: (grant: GrantRecord) => void): () => void {
    this.grantRevocationListeners.add(listener);
    return () => {
      this.grantRevocationListeners.delete(listener);
    };
  }

  getPrincipal(principalId: string): PrincipalRecord | undefined {
    return this.principals.get(principalId);
  }

  getResourceDomain(resourceDomainId: string): ResourceDomainRecord | undefined {
    return this.domains.get(resourceDomainId);
  }

  getDomainObject(objectId: string): DomainObjectRecord | undefined {
    return this.objects.get(objectId);
  }

  registerPrincipal(principal: PrincipalRecord): void {
    if (
      principal.principal_kind === "agent" &&
      principal.owner_principal_id === null
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Agent principal must declare an owner_principal_id.",
      );
    }
    this.principals.set(principal.principal_id, Object.freeze({ ...principal }));
  }

  registerOrganization(org: OrganizationRecord): void {
    this.organizations.set(org.organization_id, Object.freeze({ ...org }));
    if (!this.orgMembers.has(org.organization_id)) {
      this.orgMembers.set(org.organization_id, new Set<string>());
    }
  }

  addOrganizationMember(organizationId: string, principalId: string): void {
    let members = this.orgMembers.get(organizationId);
    if (!members) {
      members = new Set<string>();
      this.orgMembers.set(organizationId, members);
    }
    members.add(principalId);

    let principalOrgs = this.orgsByPrincipal.get(principalId);
    if (!principalOrgs) {
      principalOrgs = new Set<string>();
      this.orgsByPrincipal.set(principalId, principalOrgs);
    }
    principalOrgs.add(organizationId);
  }

  removeOrganizationMember(organizationId: string, principalId: string): void {
    this.orgMembers.get(organizationId)?.delete(principalId);
    this.orgsByPrincipal.get(principalId)?.delete(organizationId);
  }

  registerResourceDomain(domain: ResourceDomainRecord): void {
    const frozen = Object.freeze({ ...domain });
    this.domains.set(domain.resource_domain_id, frozen);

    if (domain.domain_kind === "personal" && domain.owner_principal_id !== null) {
      let owned = this.personalDomainsByOwner.get(domain.owner_principal_id);
      if (!owned) {
        owned = new Set<string>();
        this.personalDomainsByOwner.set(domain.owner_principal_id, owned);
      }
      owned.add(domain.resource_domain_id);
    }

    if (domain.domain_kind === "organization" && domain.organization_id !== null) {
      let orgDomains = this.orgDomainsByOrg.get(domain.organization_id);
      if (!orgDomains) {
        orgDomains = new Set<string>();
        this.orgDomainsByOrg.set(domain.organization_id, orgDomains);
      }
      orgDomains.add(domain.resource_domain_id);
    }

    if (domain.is_public === true) {
      this.publicDomainIds.add(domain.resource_domain_id);
    } else {
      this.publicDomainIds.delete(domain.resource_domain_id);
    }
  }

  addSharedConversationMember(
    resourceDomainId: string,
    principalId: string,
  ): void {
    let set = this.conversationMembers.get(resourceDomainId);
    if (!set) {
      set = new Set<string>();
      this.conversationMembers.set(resourceDomainId, set);
    }
    set.add(principalId);

    let shared = this.sharedDomainsByPrincipal.get(principalId);
    if (!shared) {
      shared = new Set<string>();
      this.sharedDomainsByPrincipal.set(principalId, shared);
    }
    shared.add(resourceDomainId);
  }

  removeSharedConversationMember(
    resourceDomainId: string,
    principalId: string,
  ): void {
    this.conversationMembers.get(resourceDomainId)?.delete(principalId);
    this.sharedDomainsByPrincipal.get(principalId)?.delete(resourceDomainId);
  }

  issueGrant(grant: GrantRecord): void {
    const frozen = Object.freeze({ ...grant });
    this.grants.set(grant.grant_id, frozen);
    let granteeMap = this.grantsByGrantee.get(grant.grantee_principal_id);
    if (!granteeMap) {
      granteeMap = new Map<string, GrantRecord>();
      this.grantsByGrantee.set(grant.grantee_principal_id, granteeMap);
    }
    granteeMap.set(grant.grant_id, frozen);
  }

  revokeGrant(grantId: string, revokedAtIso = new Date().toISOString()): void {
    const existing = this.grants.get(grantId);
    if (!existing) {
      return;
    }
    const revokedRecord = Object.freeze({
      ...existing,
      revoked_at: revokedAtIso,
    });
    this.grants.set(grantId, revokedRecord);
    this.grantsByGrantee
      .get(existing.grantee_principal_id)
      ?.set(grantId, revokedRecord);
    for (const listener of this.grantRevocationListeners) {
      listener(revokedRecord);
    }
  }

  putDomainObject(
    obj: DomainObjectRecord,
    options?: {
      readonly conversation_id?: string | null;
      readonly created_at?: string;
      readonly skip_search_index?: boolean;
    },
  ): void {
    const frozen = Object.freeze({ ...obj });
    this.objects.set(obj.object_id, frozen);
    if (options?.skip_search_index !== true) {
      this.searchEngine.upsertDocument({
        object_id: frozen.object_id,
        resource_domain_id: frozen.resource_domain_id,
        object_kind: frozen.object_kind,
        version: frozen.version,
        title: frozen.title,
        body_text: frozen.body_text,
        status: "active",
        ...(options?.conversation_id !== undefined
          ? { conversation_id: options.conversation_id }
          : {}),
        ...(options?.created_at !== undefined
          ? { created_at: options.created_at }
          : {}),
      });
    }
  }

  removeDomainObject(objectId: string): void {
    this.objects.delete(objectId);
    this.searchEngine.removeDocument(objectId);
  }

  putPublicProfile(profile: PublicProfileRecord): void {
    this.profiles.set(profile.principal_id, Object.freeze({ ...profile }));
  }

  blockPrincipal(blockerPrincipalId: string, blockedPrincipalId: string): void {
    this.blockedPairs.add(`${blockerPrincipalId}::${blockedPrincipalId}`);
  }

  isBlocked(senderPrincipalId: string, recipientPrincipalId: string): boolean {
    return this.blockedPairs.has(
      `${recipientPrincipalId}::${senderPrincipalId}`,
    );
  }

  private hasActiveGrant(
    principalId: string,
    domainId: string,
    action: PolicyAction,
    objectId: string | undefined,
    objectVersion: number | undefined,
    nowMs: number,
  ): boolean {
    const principalGrants = this.grantsByGrantee.get(principalId);
    if (!principalGrants) {
      return false;
    }
    for (const grant of principalGrants.values()) {
      if (grant.resource_domain_id !== domainId) continue;
      if (grant.revoked_at !== null) continue;
      if (grant.expires_at !== null && Date.parse(grant.expires_at) <= nowMs) {
        continue;
      }
      if (!grant.allowed_actions.includes(action)) continue;
      if (
        grant.target_object_id !== "*" &&
        objectId !== undefined &&
        grant.target_object_id !== objectId
      ) {
        continue;
      }
      if (
        grant.target_object_id !== "*" &&
        objectId === undefined
      ) {
        continue;
      }
      if (
        grant.target_version !== null &&
        objectVersion !== undefined &&
        grant.target_version !== objectVersion
      ) {
        continue;
      }
      return true;
    }
    return false;
  }

  /**
   * Stage-1 explicit accessible domain scope resolver (`TASK-V07-STEP5`, PRD v0.7 Ch 9.5):
   * Runs strictly in `O(user_domains + user_grants)` using reverse-index maps, never
   * scanning unrelated tenants, domains, or full object tables.
   */
  resolveAccessibleScopeSet(params: {
    readonly resolved_principal_id: string;
    readonly action: PolicyAction;
    readonly nowIso?: string;
  }): AccessibleScopeSet {
    const principal = this.principals.get(params.resolved_principal_id);
    if (!principal) {
      return Object.freeze({
        principal_id: params.resolved_principal_id,
        accessible_domain_ids: Object.freeze([]),
        full_domain_ids: new Set<string>(),
        object_grants_by_domain: new Map<string, ReadonlySet<string>>(),
      });
    }

    const nowMs = Date.parse(params.nowIso ?? new Date().toISOString());
    const fullDomainIds = new Set<string>();
    const objectGrantsByDomain = new Map<string, Set<string>>();

    const isAllowedForManagedOrg = (domain: ResourceDomainRecord): boolean => {
      if (
        principal.managed_organization_id === null ||
        domain.organization_id === principal.managed_organization_id
      ) {
        return true;
      }
      const managedOrg = this.organizations.get(
        principal.managed_organization_id,
      );
      return !(managedOrg && !managedOrg.allow_external_collaboration);
    };

    if (principal.principal_kind === "human") {
      // 1. Personal domains owned by this human principal
      const owned = this.personalDomainsByOwner.get(principal.principal_id);
      if (owned) {
        for (const domainId of owned) {
          const dom = this.domains.get(domainId);
          if (dom && isAllowedForManagedOrg(dom)) {
            fullDomainIds.add(domainId);
          }
        }
      }

      // 2. Organization domains where this human is a member
      if (
        params.action === "read" ||
        params.action === "write" ||
        params.action === "search" ||
        params.action === "download" ||
        params.action === "delegate" ||
        params.action === "approve_human"
      ) {
        const memberOrgs = this.orgsByPrincipal.get(principal.principal_id);
        if (memberOrgs) {
          for (const orgId of memberOrgs) {
            const orgDomains = this.orgDomainsByOrg.get(orgId);
            if (!orgDomains) continue;
            for (const domainId of orgDomains) {
              const dom = this.domains.get(domainId);
              if (dom && isAllowedForManagedOrg(dom)) {
                fullDomainIds.add(domainId);
              }
            }
          }
        }
      }

      // 3. Shared conversation domains where this human is a member
      if (
        params.action === "read" ||
        params.action === "write" ||
        params.action === "search"
      ) {
        const shared = this.sharedDomainsByPrincipal.get(principal.principal_id);
        if (shared) {
          for (const domainId of shared) {
            const dom = this.domains.get(domainId);
            if (dom && isAllowedForManagedOrg(dom)) {
              fullDomainIds.add(domainId);
            }
          }
        }
      }
    }

    // 4. Public domains for read/search
    if (params.action === "read" || params.action === "search") {
      for (const domainId of this.publicDomainIds) {
        const dom = this.domains.get(domainId);
        if (dom && isAllowedForManagedOrg(dom)) {
          fullDomainIds.add(domainId);
        }
      }
    }

    // 5. Explicit active scoped Grants held by this principal (O(user's grants))
    const principalGrants = this.grantsByGrantee.get(principal.principal_id);
    if (principalGrants) {
      for (const grant of principalGrants.values()) {
        if (grant.revoked_at !== null) continue;
        if (grant.expires_at !== null && Date.parse(grant.expires_at) <= nowMs) {
          continue;
        }
        if (!grant.allowed_actions.includes(params.action)) continue;

        const dom = this.domains.get(grant.resource_domain_id);
        if (!dom || !isAllowedForManagedOrg(dom)) continue;

        // Enforce locked-down org external barrier before admitting candidate domain
        if (dom.domain_kind === "organization" && dom.organization_id !== null) {
          const org = this.organizations.get(dom.organization_id);
          const isMember =
            this.orgMembers.get(dom.organization_id)?.has(principal.principal_id) ===
            true;
          if (org && !org.allow_external_collaboration && !isMember) {
            continue;
          }
        }

        if (grant.target_object_id === "*") {
          fullDomainIds.add(grant.resource_domain_id);
        } else {
          let objSet = objectGrantsByDomain.get(grant.resource_domain_id);
          if (!objSet) {
            objSet = new Set<string>();
            objectGrantsByDomain.set(grant.resource_domain_id, objSet);
          }
          objSet.add(grant.target_object_id);
        }
      }
    }

    const accessibleSet = new Set<string>(fullDomainIds);
    for (const domainId of objectGrantsByDomain.keys()) {
      accessibleSet.add(domainId);
    }

    const readonlyGrantsMap = new Map<string, ReadonlySet<string>>();
    for (const [domainId, objSet] of objectGrantsByDomain.entries()) {
      readonlyGrantsMap.set(domainId, objSet);
    }

    return Object.freeze({
      principal_id: principal.principal_id,
      accessible_domain_ids: Object.freeze(
        [...accessibleSet].sort((a, b) => a.localeCompare(b)),
      ),
      full_domain_ids: fullDomainIds,
      object_grants_by_domain: readonlyGrantsMap,
    });
  }

  authorize(req: AuthorizationRequest): PrincipalRecord {
    const principal = this.principals.get(req.resolved_principal_id);
    if (!principal) {
      throw new BotCampApiError(
        API_ERROR_CODES.UNAUTHORIZED,
        401,
        `Unknown principal "${req.resolved_principal_id}".`,
      );
    }

    // Anti-impersonation: Agent cannot assert human Principal kind or perform human-only approvals
    if (
      req.asserted_principal_kind !== undefined &&
      req.asserted_principal_kind !== principal.principal_kind
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.PRINCIPAL_IMPERSONATION_BLOCKED,
        403,
        `Principal "${principal.principal_id}" (${principal.principal_kind}) cannot impersonate "${req.asserted_principal_kind}".`,
      );
    }
    if (
      req.action === "approve_human" &&
      principal.principal_kind !== "human"
    ) {
      throw new BotCampApiError(
        API_ERROR_CODES.PRINCIPAL_IMPERSONATION_BLOCKED,
        403,
        "Agent principals cannot approve human-gated platform decisions.",
      );
    }

    // Note: req.untrusted_client_org_id is deliberately ignored in favor of domain & server membership.
    const domain = this.domains.get(req.resource_domain_id);
    if (!domain) {
      throw new BotCampApiError(
        API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
        403,
        `Unknown or inaccessible ResourceDomain "${req.resource_domain_id}".`,
      );
    }

    const nowMs = Date.parse(req.nowIso ?? new Date().toISOString());

    // Organization external collaboration barrier (AT-02, G4-01)
    if (domain.domain_kind === "organization" && domain.organization_id !== null) {
      const org = this.organizations.get(domain.organization_id);
      const members = this.orgMembers.get(domain.organization_id);
      const callerIsOrgMember = members?.has(principal.principal_id) === true;

      if (
        org &&
        !org.allow_external_collaboration &&
        req.target_collaborator_principal_id !== undefined
      ) {
        const targetIsMember =
          members?.has(req.target_collaborator_principal_id) === true;
        if (!targetIsMember) {
          throw new BotCampApiError(
            API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION,
            403,
            `Organization "${org.organization_id}" forbids external sharing or collaboration.`,
          );
        }
      }

      if (
        callerIsOrgMember &&
        principal.principal_kind === "human" &&
        (req.action === "read" ||
          req.action === "write" ||
          req.action === "search" ||
          req.action === "download" ||
          req.action === "delegate" ||
          req.action === "approve_human")
      ) {
        return principal;
      }

      if (
        org &&
        !org.allow_external_collaboration &&
        !callerIsOrgMember
      ) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION,
          403,
          `Organization "${org.organization_id}" forbids access by external principals.`,
        );
      }
    }

    // Managed agent belonging to a locked-down organization cannot be used in external domains
    if (
      principal.managed_organization_id !== null &&
      domain.organization_id !== principal.managed_organization_id
    ) {
      const managedOrg = this.organizations.get(
        principal.managed_organization_id,
      );
      if (managedOrg && !managedOrg.allow_external_collaboration) {
        throw new BotCampApiError(
          API_ERROR_CODES.FORBIDDEN_EXTERNAL_COLLABORATION,
          403,
          `Managed principal "${principal.principal_id}" cannot act outside organization "${managedOrg.organization_id}".`,
        );
      }
    }

    // Personal domain owner check (humans own their personal domain; agents still require explicit Grants)
    if (
      domain.domain_kind === "personal" &&
      principal.principal_kind === "human" &&
      domain.owner_principal_id === principal.principal_id
    ) {
      return principal;
    }

    // Shared conversation membership check (humans in shared chat can read/write/search conversation messages;
    // agents ALWAYS require explicit scoped Grants for bounded message/file access per AT-04 / G3-01)
    if (
      domain.domain_kind === "shared_conversation" &&
      principal.principal_kind === "human" &&
      this.conversationMembers.get(domain.resource_domain_id)?.has(
        principal.principal_id,
      ) === true &&
      (req.action === "read" || req.action === "write" || req.action === "search")
    ) {
      return principal;
    }

    // Public domain read/search allowance (for explicitly published public channels)
    if (
      domain.is_public === true &&
      (req.action === "read" || req.action === "search")
    ) {
      return principal;
    }

    // Explicit scoped Grant check
    if (
      this.hasActiveGrant(
        principal.principal_id,
        domain.resource_domain_id,
        req.action,
        req.object_id,
        req.object_version,
        nowMs,
      )
    ) {
      return principal;
    }

    throw new BotCampApiError(
      API_ERROR_CODES.FORBIDDEN_RESOURCE_DOMAIN,
      403,
      `Principal "${principal.principal_id}" lacks "${req.action}" permission in domain "${domain.resource_domain_id}".`,
    );
  }

  /**
   * Two-Stage Same-Transaction Authorized Search (`TASK-V07-STEP5`, G1-05, AT-11, AT-35):
   * Delegates to `TwoStageSearchEngine` (Stage 1 explicit domain-set index pruning +
   * Stage 2 row-level `authorize()` check BEFORE computing hit counts, titles, or snippets).
   */
  searchAuthorizedObjects(params: {
    readonly resolved_principal_id: string;
    readonly query: string;
    readonly category?: SearchCategory;
    readonly conversation_id?: string;
    readonly limit?: number;
    readonly nowIso?: string;
  }): TwoStageSearchResult {
    return this.searchEngine.search(params);
  }

  /**
   * Public directory listing (AT-02, AT-15):
   * Returns ONLY profiles explicitly published on the current deployment instance.
   * Private deployments never pull external SaaS directory entries by default.
   */
  listDirectory(options?: {
    readonly deploymentMode?: "saas" | "private";
  }): readonly PublicProfileRecord[] {
    const mode = options?.deploymentMode ?? "saas";
    const visible: PublicProfileRecord[] = [];
    for (const profile of this.profiles.values()) {
      if (!profile.explicitly_published) {
        continue;
      }
      if (mode === "private" && profile.deployment_origin !== "local_instance") {
        continue;
      }
      visible.push(profile);
    }
    return Object.freeze(visible);
  }
}

/**
 * Server-side policy evaluation for direct low-impact delegation (Chapter 5, G2-07, AT-12):
 * Never lets the LLM self-certify "low impact". Casual group chat, external post citations,
 * and agent self-suggestions NEVER auto-authorize execution.
 */
export function evaluateDirectDelegationPolicy(
  input: DirectDelegationEvaluationInput,
): DirectDelegationDecision {
  if (
    !input.sender_has_delegate_grant ||
    !input.explicitly_addressed_to_agent ||
    input.source_kind !== "direct_user_message"
  ) {
    return Object.freeze({
      decision: "deny",
      reason:
        "Casual chat, external content, or unaddressed/unauthorized messages never create execution authority.",
    });
  }

  if (
    input.requests_new_directory_scope ||
    input.exceeds_budget_limit ||
    input.triggers_external_publication
  ) {
    return Object.freeze({
      decision: "require_platform_approval",
      reason:
        "Action expands directory scope, exceeds budget, or publishes externally; explicit platform approval required.",
    });
  }

  return Object.freeze({
    decision: "auto_execute",
    reason: "Authorized low-impact request within existing grants and budget.",
  });
}

export interface RlsSqlConnection {
  readonly connectionId: string;
  executeSql(sql: string, params?: readonly string[]): Promise<void>;
  getSessionSetting(key: string): string | null;
}

/**
 * Connection-pool checkout/release guard for PostgreSQL Row-Level Security (G0-03):
 * Forces `RESET ALL` both before setting `app.principal_id` and in a `finally`
 * block before returning the connection to the pool, eliminating cross-tenant bleed.
 */
export class RlsConnectionPoolGuard {
  private readonly idleConnections: RlsSqlConnection[];

  constructor(connections: readonly RlsSqlConnection[]) {
    this.idleConnections = [...connections];
  }

  async withPrincipalTransaction<T>(
    principalId: string,
    work: (conn: RlsSqlConnection) => Promise<T>,
  ): Promise<T> {
    if (!/^[a-zA-Z0-9_.:-]+$/.test(principalId)) {
      throw new BotCampApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        400,
        "Invalid principalId format for RLS session binding.",
      );
    }

    const conn = this.idleConnections.pop();
    if (!conn) {
      throw new Error("No available database connection in pool.");
    }

    try {
      await conn.executeSql("RESET ALL");
      await conn.executeSql("BEGIN");
      await conn.executeSql(
        "SELECT set_config('app.principal_id', $1, true)",
        [principalId],
      );
      const result = await work(conn);
      await conn.executeSql("COMMIT");
      return result;
    } catch (error) {
      try {
        await conn.executeSql("ROLLBACK");
      } catch {
        // Ignore rollback failure and proceed to mandatory RESET ALL
      }
      throw error;
    } finally {
      await conn.executeSql("RESET ALL");
      this.idleConnections.push(conn);
    }
  }
}
