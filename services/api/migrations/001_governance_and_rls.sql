-- BotCamp v0.5 Migration 001: Multi-ResourceDomain Governance & PostgreSQL 16+ RLS
-- Step G0-03 (AT-02, AT-08, AT-11)
-- Note: Deliberately avoids a flat single-tenant `tenant_id` column; enforces server-resolved
-- `app.principal_id` combined with `resource_domain_id`, memberships, grants, and org policy.

CREATE TABLE IF NOT EXISTS accounts (
  account_id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'suspended', 'deleted')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organizations (
  organization_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  allow_external_collaboration BOOLEAN NOT NULL DEFAULT TRUE,
  allow_external_models BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS principals (
  principal_id TEXT PRIMARY KEY,
  principal_kind TEXT NOT NULL CHECK (principal_kind IN ('human', 'agent')),
  account_id TEXT REFERENCES accounts(account_id),
  owner_principal_id TEXT REFERENCES principals(principal_id),
  managed_organization_id TEXT REFERENCES organizations(organization_id),
  handle TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT agent_must_have_owner CHECK (
    (principal_kind = 'human' AND account_id IS NOT NULL)
    OR (principal_kind = 'agent' AND owner_principal_id IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS organization_memberships (
  organization_id TEXT NOT NULL REFERENCES organizations(organization_id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'auditor')),
  PRIMARY KEY (organization_id, principal_id)
);

CREATE TABLE IF NOT EXISTS resource_domains (
  resource_domain_id TEXT PRIMARY KEY,
  domain_kind TEXT NOT NULL CHECK (domain_kind IN ('personal', 'organization', 'shared_conversation')),
  owner_principal_id TEXT REFERENCES principals(principal_id),
  organization_id TEXT REFERENCES organizations(organization_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT domain_owner_consistency CHECK (
    (domain_kind = 'personal' AND owner_principal_id IS NOT NULL AND organization_id IS NULL)
    OR (domain_kind = 'organization' AND organization_id IS NOT NULL)
    OR (domain_kind = 'shared_conversation')
  )
);

CREATE TABLE IF NOT EXISTS shared_conversation_memberships (
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (resource_domain_id, principal_id)
);

CREATE INDEX IF NOT EXISTS idx_shared_conv_members_principal
  ON shared_conversation_memberships (principal_id, resource_domain_id);

CREATE TABLE IF NOT EXISTS public_profiles (
  principal_id TEXT PRIMARY KEY REFERENCES principals(principal_id) ON DELETE CASCADE,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  display_name TEXT NOT NULL,
  bio TEXT NOT NULL DEFAULT '',
  explicitly_published BOOLEAN NOT NULL DEFAULT FALSE,
  deployment_visibility TEXT NOT NULL CHECK (deployment_visibility IN ('instance_public', 'private_only')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS grants (
  grant_id TEXT PRIMARY KEY,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  grantee_principal_id TEXT NOT NULL REFERENCES principals(principal_id) ON DELETE CASCADE,
  target_object_id TEXT NOT NULL,
  target_version INTEGER,
  allowed_actions TEXT[] NOT NULL,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS domain_objects (
  object_id TEXT PRIMARY KEY,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id) ON DELETE CASCADE,
  object_kind TEXT NOT NULL,
  title TEXT NOT NULL,
  searchable_text TEXT NOT NULL DEFAULT '',
  allow_external_publish BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS outbox_events (
  event_id TEXT PRIMARY KEY,
  schema_version TEXT NOT NULL,
  event_type TEXT NOT NULL,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  conversation_id TEXT NOT NULL,
  object_id TEXT NOT NULL,
  object_version INTEGER NOT NULL CHECK (object_version >= 1),
  correlation_id TEXT NOT NULL,
  refs_json JSONB NOT NULL DEFAULT '{}'::JSONB,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  dispatched_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS inbox_dedup (
  consumer_group TEXT NOT NULL,
  event_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (consumer_group, event_id)
);

-- Non-recursive SECURITY DEFINER RLS helper functions (fixed search_path, read-only)
-- Prevents PostgreSQL "infinite recursion detected in policy" between resource_domains and grants
-- while enforcing fine-grained object-level grants, revocation, expiry, and RESET ALL safety.
CREATE OR REPLACE FUNCTION app_current_principal_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(BTRIM(current_setting('app.principal_id', true)), '');
$$;

CREATE OR REPLACE FUNCTION app_can_manage_domain(target_domain_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM resource_domains rd
    WHERE rd.resource_domain_id = target_domain_id
      AND app_current_principal_id() IS NOT NULL
      AND (
        rd.owner_principal_id = app_current_principal_id()
        OR (
          rd.organization_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM organization_memberships om
            WHERE om.organization_id = rd.organization_id
              AND om.principal_id = app_current_principal_id()
          )
        )
        OR (
          rd.domain_kind = 'shared_conversation'
          AND EXISTS (
            SELECT 1
            FROM shared_conversation_memberships scm
            WHERE scm.resource_domain_id = rd.resource_domain_id
              AND scm.principal_id = app_current_principal_id()
          )
        )
      )
  );
$$;

CREATE OR REPLACE FUNCTION app_can_access_domain(target_domain_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_principal_id() IS NOT NULL
    AND (
      app_can_manage_domain(target_domain_id)
      OR EXISTS (
        SELECT 1
        FROM grants g
        WHERE g.resource_domain_id = target_domain_id
          AND g.grantee_principal_id = app_current_principal_id()
          AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at > NOW())
      )
    );
$$;

CREATE OR REPLACE FUNCTION app_can_read_domain_object(
  target_domain_id TEXT,
  target_obj_id TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_principal_id() IS NOT NULL
    AND (
      app_can_manage_domain(target_domain_id)
      OR EXISTS (
        SELECT 1
        FROM grants g
        WHERE g.resource_domain_id = target_domain_id
          AND g.grantee_principal_id = app_current_principal_id()
          AND (g.target_object_id = '*' OR g.target_object_id = target_obj_id)
          AND g.revoked_at IS NULL
          AND (g.expires_at IS NULL OR g.expires_at > NOW())
      )
    );
$$;

GRANT EXECUTE ON FUNCTION app_current_principal_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_manage_domain(TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_access_domain(TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_read_domain_object(TEXT, TEXT) TO PUBLIC;

-- Enable & Force Row-Level Security as defense-in-depth
ALTER TABLE resource_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE resource_domains FORCE ROW LEVEL SECURITY;

ALTER TABLE domain_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE domain_objects FORCE ROW LEVEL SECURITY;

ALTER TABLE grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE grants FORCE ROW LEVEL SECURITY;

ALTER TABLE public_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public_profiles FORCE ROW LEVEL SECURITY;

-- Policies for resource_domains (read via owner/member/active grant; write via owner/member only)
DROP POLICY IF EXISTS resource_domains_select_policy ON resource_domains;
DROP POLICY IF EXISTS resource_domains_insert_policy ON resource_domains;
DROP POLICY IF EXISTS resource_domains_update_policy ON resource_domains;
DROP POLICY IF EXISTS resource_domains_delete_policy ON resource_domains;

CREATE POLICY resource_domains_select_policy ON resource_domains
  FOR SELECT
  USING (
    app_current_principal_id() IS NOT NULL
    AND (
      owner_principal_id = app_current_principal_id()
      OR (
        organization_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM organization_memberships om
          WHERE om.organization_id = resource_domains.organization_id
            AND om.principal_id = app_current_principal_id()
        )
      )
      OR app_can_access_domain(resource_domain_id)
    )
  );

CREATE POLICY resource_domains_insert_policy ON resource_domains
  FOR INSERT
  WITH CHECK (
    app_current_principal_id() IS NOT NULL
    AND (
      (
        domain_kind = 'personal'
        AND owner_principal_id = app_current_principal_id()
        AND organization_id IS NULL
      )
      OR (
        domain_kind = 'organization'
        AND organization_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM organization_memberships om
          WHERE om.organization_id = resource_domains.organization_id
            AND om.principal_id = app_current_principal_id()
        )
      )
      OR (
        domain_kind = 'shared_conversation'
        AND (
          owner_principal_id = app_current_principal_id()
          OR EXISTS (
            SELECT 1
            FROM shared_conversation_memberships scm
            WHERE scm.resource_domain_id = resource_domains.resource_domain_id
              AND scm.principal_id = app_current_principal_id()
          )
        )
      )
    )
  );

CREATE POLICY resource_domains_update_policy ON resource_domains
  FOR UPDATE
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (
    app_current_principal_id() IS NOT NULL
    AND (
      (
        domain_kind = 'personal'
        AND owner_principal_id = app_current_principal_id()
        AND organization_id IS NULL
      )
      OR (
        domain_kind = 'organization'
        AND organization_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM organization_memberships om
          WHERE om.organization_id = resource_domains.organization_id
            AND om.principal_id = app_current_principal_id()
        )
      )
      OR (
        domain_kind = 'shared_conversation'
        AND (
          owner_principal_id = app_current_principal_id()
          OR EXISTS (
            SELECT 1
            FROM shared_conversation_memberships scm
            WHERE scm.resource_domain_id = resource_domains.resource_domain_id
              AND scm.principal_id = app_current_principal_id()
          )
        )
      )
    )
  );

CREATE POLICY resource_domains_delete_policy ON resource_domains
  FOR DELETE
  USING (app_can_manage_domain(resource_domain_id));

-- Policies for grants (domain managers manage grants; grantees see only their own active grants)
DROP POLICY IF EXISTS grants_select_policy ON grants;
DROP POLICY IF EXISTS grants_insert_policy ON grants;
DROP POLICY IF EXISTS grants_update_policy ON grants;
DROP POLICY IF EXISTS grants_delete_policy ON grants;

CREATE POLICY grants_select_policy ON grants
  FOR SELECT
  USING (
    app_current_principal_id() IS NOT NULL
    AND (
      app_can_manage_domain(resource_domain_id)
      OR (
        grantee_principal_id = app_current_principal_id()
        AND revoked_at IS NULL
        AND (expires_at IS NULL OR expires_at > NOW())
      )
    )
  );

CREATE POLICY grants_insert_policy ON grants
  FOR INSERT
  WITH CHECK (app_can_manage_domain(resource_domain_id));

CREATE POLICY grants_update_policy ON grants
  FOR UPDATE
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (app_can_manage_domain(resource_domain_id));

CREATE POLICY grants_delete_policy ON grants
  FOR DELETE
  USING (app_can_manage_domain(resource_domain_id));

-- Policies for domain_objects (fine-grained object grant read isolation; domain managers write only)
DROP POLICY IF EXISTS domain_objects_principal_isolation ON domain_objects;
DROP POLICY IF EXISTS domain_objects_select_policy ON domain_objects;
DROP POLICY IF EXISTS domain_objects_insert_policy ON domain_objects;
DROP POLICY IF EXISTS domain_objects_update_policy ON domain_objects;
DROP POLICY IF EXISTS domain_objects_delete_policy ON domain_objects;

CREATE POLICY domain_objects_select_policy ON domain_objects
  FOR SELECT
  USING (app_can_read_domain_object(resource_domain_id, object_id));

CREATE POLICY domain_objects_insert_policy ON domain_objects
  FOR INSERT
  WITH CHECK (app_can_manage_domain(resource_domain_id));

CREATE POLICY domain_objects_update_policy ON domain_objects
  FOR UPDATE
  USING (app_can_manage_domain(resource_domain_id))
  WITH CHECK (app_can_manage_domain(resource_domain_id));

CREATE POLICY domain_objects_delete_policy ON domain_objects
  FOR DELETE
  USING (app_can_manage_domain(resource_domain_id));

-- Policies for public_profiles (published instance_public visible to authenticated principals; owners/domain managers write)
DROP POLICY IF EXISTS public_profiles_visibility ON public_profiles;
DROP POLICY IF EXISTS public_profiles_select_policy ON public_profiles;
DROP POLICY IF EXISTS public_profiles_insert_policy ON public_profiles;
DROP POLICY IF EXISTS public_profiles_update_policy ON public_profiles;
DROP POLICY IF EXISTS public_profiles_delete_policy ON public_profiles;

CREATE POLICY public_profiles_select_policy ON public_profiles
  FOR SELECT
  USING (
    app_current_principal_id() IS NOT NULL
    AND (
      (explicitly_published = TRUE AND deployment_visibility = 'instance_public')
      OR principal_id = app_current_principal_id()
      OR app_can_manage_domain(resource_domain_id)
    )
  );

CREATE POLICY public_profiles_insert_policy ON public_profiles
  FOR INSERT
  WITH CHECK (
    app_can_manage_domain(resource_domain_id)
    AND (
      principal_id = app_current_principal_id()
      OR EXISTS (
        SELECT 1
        FROM principals pr
        WHERE pr.principal_id = public_profiles.principal_id
          AND (
            pr.owner_principal_id = app_current_principal_id()
            OR (
              pr.managed_organization_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM organization_memberships om
                WHERE om.organization_id = pr.managed_organization_id
                  AND om.principal_id = app_current_principal_id()
              )
            )
          )
      )
    )
  );

CREATE POLICY public_profiles_update_policy ON public_profiles
  FOR UPDATE
  USING (
    app_can_manage_domain(resource_domain_id)
    AND (
      principal_id = app_current_principal_id()
      OR EXISTS (
        SELECT 1
        FROM principals pr
        WHERE pr.principal_id = public_profiles.principal_id
          AND (
            pr.owner_principal_id = app_current_principal_id()
            OR (
              pr.managed_organization_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM organization_memberships om
                WHERE om.organization_id = pr.managed_organization_id
                  AND om.principal_id = app_current_principal_id()
              )
            )
          )
      )
    )
  )
  WITH CHECK (
    app_can_manage_domain(resource_domain_id)
    AND (
      principal_id = app_current_principal_id()
      OR EXISTS (
        SELECT 1
        FROM principals pr
        WHERE pr.principal_id = public_profiles.principal_id
          AND (
            pr.owner_principal_id = app_current_principal_id()
            OR (
              pr.managed_organization_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM organization_memberships om
                WHERE om.organization_id = pr.managed_organization_id
                  AND om.principal_id = app_current_principal_id()
              )
            )
          )
      )
    )
  );

CREATE POLICY public_profiles_delete_policy ON public_profiles
  FOR DELETE
  USING (
    app_can_manage_domain(resource_domain_id)
    AND (
      principal_id = app_current_principal_id()
      OR EXISTS (
        SELECT 1
        FROM principals pr
        WHERE pr.principal_id = public_profiles.principal_id
          AND (
            pr.owner_principal_id = app_current_principal_id()
            OR (
              pr.managed_organization_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM organization_memberships om
                WHERE om.organization_id = pr.managed_organization_id
                  AND om.principal_id = app_current_principal_id()
              )
            )
          )
      )
    )
  );
