-- BotCamp v0.7 Migration 002: Lean Agent Profiles, Task-Scoped Grants, Staging Manifests & Stage-1 Filter Indexes
-- Step 1 (PRD v0.7 Chapters 5, 9.5, 9.6, 9.7, 9.9; AT-26, AT-31, AT-32, AT-34, AT-35)
-- Note: Replaces heavy v0.5 gamification tables (moved to packages-optional/migrations/) with lean business identity & scoped data-plane tables.

CREATE TABLE IF NOT EXISTS agent_profiles (
  agent_id TEXT PRIMARY KEY REFERENCES principals(principal_id) ON DELETE CASCADE,
  owner_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  avatar_ref TEXT NOT NULL DEFAULT 'builtin:bot-default-01',
  duty_version INTEGER NOT NULL DEFAULT 1 CHECK (duty_version >= 1),
  duty_summary TEXT NOT NULL,
  connector_id TEXT NOT NULL,
  default_permission_profile TEXT NOT NULL CHECK (
    default_permission_profile IN (
      'read_only_probe',
      'managed_workspace',
      'interactive_native_approval'
    )
  ),
  connection_verified BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_duty_versions (
  agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  duty_version INTEGER NOT NULL CHECK (duty_version >= 1),
  duty_summary TEXT NOT NULL,
  created_by_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (agent_id, duty_version)
);

CREATE TABLE IF NOT EXISTS task_scoped_grants (
  scoped_grant_id TEXT PRIMARY KEY,
  token_sha256 TEXT UNIQUE NOT NULL,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  execution_generation INTEGER NOT NULL CHECK (execution_generation >= 1),
  runner_device_id TEXT,
  permission_profile TEXT NOT NULL CHECK (
    permission_profile IN (
      'read_only_probe',
      'managed_workspace',
      'interactive_native_approval'
    )
  ),
  allowed_citation_ids TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  artifact_upload_prefix TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (attempt_id, execution_generation)
);

CREATE TABLE IF NOT EXISTS staging_manifests (
  manifest_id TEXT PRIMARY KEY,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('input_staging', 'output_collection')),
  files_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  filtered_sensitive_count INTEGER NOT NULL DEFAULT 0 CHECK (filtered_sensitive_count >= 0),
  total_bytes BIGINT NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Stage-1 Explicit Domain Set Pre-Computation & Search Composite Indexes (PRD v0.7 Ch 9.5, AT-35)
CREATE INDEX IF NOT EXISTS idx_resource_domains_owner_principal
  ON resource_domains (owner_principal_id)
  WHERE owner_principal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_resource_domains_organization
  ON resource_domains (organization_id)
  WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_org_memberships_principal
  ON organization_memberships (principal_id, organization_id);

CREATE INDEX IF NOT EXISTS idx_grants_active_grantee_domain
  ON grants (grantee_principal_id, resource_domain_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_domain_objects_domain_kind_created
  ON domain_objects (resource_domain_id, object_kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_outbox_events_conv_occurred
  ON outbox_events (conversation_id, occurred_at ASC);

-- Non-recursive SECURITY DEFINER helper for agent_duty_versions RLS
CREATE OR REPLACE FUNCTION app_can_manage_agent_profile(target_agent_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_principal_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM agent_profiles ap
      WHERE ap.agent_id = target_agent_id
        AND app_can_manage_domain(ap.resource_domain_id)
    );
$$;

GRANT EXECUTE ON FUNCTION app_can_manage_agent_profile(TEXT) TO PUBLIC;

-- Defense-in-depth Row-Level Security on all new v0.7 core tables
ALTER TABLE agent_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_profiles FORCE ROW LEVEL SECURITY;

ALTER TABLE agent_duty_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_duty_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE task_scoped_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_scoped_grants FORCE ROW LEVEL SECURITY;

ALTER TABLE staging_manifests ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging_manifests FORCE ROW LEVEL SECURITY;

-- Policies for agent_profiles
DROP POLICY IF EXISTS agent_profiles_domain_isolation ON agent_profiles;
DROP POLICY IF EXISTS agent_profiles_select_policy ON agent_profiles;
DROP POLICY IF EXISTS agent_profiles_insert_policy ON agent_profiles;
DROP POLICY IF EXISTS agent_profiles_update_policy ON agent_profiles;
DROP POLICY IF EXISTS agent_profiles_delete_policy ON agent_profiles;

CREATE POLICY agent_profiles_select_policy ON agent_profiles
  FOR SELECT
  USING (app_can_manage_domain(resource_domain_id));

CREATE POLICY agent_profiles_insert_policy ON agent_profiles
  FOR INSERT
  WITH CHECK (
    app_can_manage_domain(resource_domain_id)
    AND owner_principal_id = app_current_principal_id()
  );

CREATE POLICY agent_profiles_update_policy ON agent_profiles
  FOR UPDATE
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (app_can_manage_domain(resource_domain_id));

CREATE POLICY agent_profiles_delete_policy ON agent_profiles
  FOR DELETE
  USING (app_can_manage_domain(resource_domain_id));

-- Policies for agent_duty_versions
DROP POLICY IF EXISTS agent_duty_versions_select_policy ON agent_duty_versions;
DROP POLICY IF EXISTS agent_duty_versions_insert_policy ON agent_duty_versions;
DROP POLICY IF EXISTS agent_duty_versions_update_policy ON agent_duty_versions;
DROP POLICY IF EXISTS agent_duty_versions_delete_policy ON agent_duty_versions;

CREATE POLICY agent_duty_versions_select_policy ON agent_duty_versions
  FOR SELECT
  USING (app_can_manage_agent_profile(agent_id));

CREATE POLICY agent_duty_versions_insert_policy ON agent_duty_versions
  FOR INSERT
  WITH CHECK (app_can_manage_agent_profile(agent_id));

CREATE POLICY agent_duty_versions_update_policy ON agent_duty_versions
  FOR UPDATE
  USING (app_can_manage_agent_profile(agent_id))
  WITH CHECK (app_can_manage_agent_profile(agent_id));

CREATE POLICY agent_duty_versions_delete_policy ON agent_duty_versions
  FOR DELETE
  USING (app_can_manage_agent_profile(agent_id));

-- Policies for task_scoped_grants
DROP POLICY IF EXISTS task_scoped_grants_domain_isolation ON task_scoped_grants;

CREATE POLICY task_scoped_grants_domain_isolation ON task_scoped_grants
  FOR ALL
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (app_can_manage_domain(resource_domain_id));

-- Policies for staging_manifests
DROP POLICY IF EXISTS staging_manifests_domain_isolation ON staging_manifests;

CREATE POLICY staging_manifests_domain_isolation ON staging_manifests
  FOR ALL
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (app_can_manage_domain(resource_domain_id));
