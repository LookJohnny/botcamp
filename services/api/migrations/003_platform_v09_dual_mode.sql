-- BotCamp v0.9 Migration 003: Dual-Mode Platform Schema (SQLite <-> PostgreSQL 17) & Private Session / Grant RLS
-- Step N5 (`TASK-V09-STEP5`, AT-02, AT-04, AT-11, AT-34, AT-35)
-- Mirrors every v0.8/v0.9 PlatformStore table in PostgreSQL 17 with strict FORCE ROW LEVEL SECURITY
-- on private threads, memberships, messages, uploads, workspace tasks/artifacts/reviews, and scoped grants.

-- ─── 1. Core Identity, Follow & Session Tables ──────────────────────────────

CREATE TABLE IF NOT EXISTS platform_actors (
  actor_id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'bot')),
  avatar_hue INTEGER NOT NULL DEFAULT 210,
  avatar_emoji TEXT NOT NULL DEFAULT '🙂',
  bio TEXT NOT NULL DEFAULT '',
  role_title TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  is_demo_account BOOLEAN NOT NULL DEFAULT FALSE,
  owner_actor_id TEXT REFERENCES platform_actors(actor_id),
  bot_engine TEXT CHECK (bot_engine IS NULL OR bot_engine IN ('local_oar', 'cloud_api', 'builtin')),
  oar_runtime_family TEXT CHECK (oar_runtime_family IS NULL OR oar_runtime_family IN ('antigravity', 'claude', 'codex')),
  connector_id TEXT,
  cloud_provider_id TEXT,
  cloud_model TEXT,
  system_prompt TEXT NOT NULL DEFAULT '',
  default_permission_profile TEXT CHECK (default_permission_profile IS NULL OR default_permission_profile IN ('read_only_probe', 'managed_workspace')),
  slash_commands_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  online_state TEXT NOT NULL DEFAULT 'online' CHECK (online_state IN ('online', 'offline', 'busy')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS platform_sessions (
  session_token TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_pg_platform_sessions_actor
  ON platform_sessions (actor_id);

CREATE TABLE IF NOT EXISTS platform_follows (
  follower_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  followee_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (follower_actor_id, followee_actor_id)
);
CREATE INDEX IF NOT EXISTS idx_pg_platform_follows_followee
  ON platform_follows (followee_actor_id);

-- ─── 2. IM Threads, Members, Messages, Uploads & Reactions ──────────────────

CREATE TABLE IF NOT EXISTS im_threads (
  thread_id TEXT PRIMARY KEY,
  thread_kind TEXT NOT NULL CHECK (thread_kind IN ('direct', 'group', 'channel')),
  direct_pair_key TEXT UNIQUE,
  handle TEXT UNIQUE,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  avatar_hue INTEGER NOT NULL DEFAULT 205,
  avatar_emoji TEXT NOT NULL DEFAULT '💬',
  workspace_label TEXT,
  source_project_dir TEXT,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  is_saved_messages BOOLEAN NOT NULL DEFAULT FALSE,
  pinned_message_id TEXT,
  bot_mode TEXT NOT NULL DEFAULT 'smart' CHECK (bot_mode IN ('smart', 'mention_only')),
  collab_mode TEXT NOT NULL DEFAULT 'off' CHECK (collab_mode IN ('off', 'auto_review')),
  reviewer_bot_handle TEXT,
  created_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_im_threads_last_msg
  ON im_threads (last_message_at DESC);

CREATE TABLE IF NOT EXISTS im_members (
  thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber', 'bot')),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  muted BOOLEAN NOT NULL DEFAULT FALSE,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (thread_id, actor_id)
);
CREATE INDEX IF NOT EXISTS idx_pg_im_members_actor
  ON im_members (actor_id, thread_id);

CREATE TABLE IF NOT EXISTS im_messages (
  message_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES im_threads(thread_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  sender_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  message_kind TEXT NOT NULL DEFAULT 'text' CHECK (message_kind IN ('text', 'system', 'forward', 'task_event', 'bot_stream')),
  body TEXT NOT NULL,
  reply_to_message_id TEXT REFERENCES im_messages(message_id),
  forwarded_post_id TEXT,
  forwarded_message_id TEXT REFERENCES im_messages(message_id),
  mentions_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  commands_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  attachments_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  task_id TEXT,
  streaming_state TEXT NOT NULL DEFAULT 'final' CHECK (streaming_state IN ('streaming', 'final', 'error')),
  client_message_id TEXT,
  edited_at TIMESTAMPTZ,
  retracted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (thread_id, seq),
  UNIQUE (thread_id, sender_actor_id, client_message_id)
);
CREATE INDEX IF NOT EXISTS idx_pg_im_messages_thread_seq
  ON im_messages (thread_id, seq);

CREATE TABLE IF NOT EXISTS platform_uploads (
  upload_id TEXT PRIMARY KEY,
  uploader_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  sha256 TEXT NOT NULL,
  is_image BOOLEAN NOT NULL DEFAULT FALSE,
  text_excerpt TEXT,
  data_base64 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_platform_uploads_thread
  ON platform_uploads (thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_platform_uploads_uploader
  ON platform_uploads (uploader_actor_id, created_at DESC);

CREATE TABLE IF NOT EXISTS im_reactions (
  message_id TEXT NOT NULL REFERENCES im_messages(message_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (message_id, actor_id, emoji)
);
CREATE INDEX IF NOT EXISTS idx_pg_im_reactions_msg
  ON im_reactions (message_id);

-- ─── 3. Social Feed & Comments ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS social_posts (
  post_id TEXT PRIMARY KEY,
  author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  channel_thread_id TEXT REFERENCES im_threads(thread_id),
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  tags_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  artifact_json JSONB,
  source_task_id TEXT,
  forward_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_social_posts_created
  ON social_posts (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pg_social_posts_author
  ON social_posts (author_actor_id);
CREATE INDEX IF NOT EXISTS idx_pg_social_posts_channel
  ON social_posts (channel_thread_id);

CREATE TABLE IF NOT EXISTS social_comments (
  comment_id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
  author_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  parent_comment_id TEXT REFERENCES social_comments(comment_id),
  body TEXT NOT NULL,
  mentions_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_social_comments_post
  ON social_comments (post_id, created_at ASC);

CREATE TABLE IF NOT EXISTS social_post_reactions (
  post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, actor_id, emoji)
);

CREATE TABLE IF NOT EXISTS social_bookmarks (
  post_id TEXT NOT NULL REFERENCES social_posts(post_id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (post_id, actor_id)
);

-- ─── 4. Workspace Tasks, Artifacts, Single-Hop Reviews & Runner Jobs ────────

CREATE TABLE IF NOT EXISTS workspace_tasks (
  task_id TEXT PRIMARY KEY,
  thread_id TEXT REFERENCES im_threads(thread_id),
  message_id TEXT,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  requested_by_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  assigned_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'waiting_approval', 'delivered', 'accepted', 'failed', 'stopped')),
  status_label_zh TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  source_project_dir TEXT,
  active_job_id TEXT,
  diff_sha256 TEXT,
  apply_status TEXT NOT NULL DEFAULT 'not_applicable' CHECK (apply_status IN ('not_applicable', 'pending_apply', 'applying', 'applied', 'conflict', 'rolled_back')),
  apply_error TEXT,
  applied_paths_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  applied_at TIMESTAMPTZ,
  summary TEXT NOT NULL DEFAULT '',
  needs_user_decision BOOLEAN NOT NULL DEFAULT FALSE,
  pending_decision_summary TEXT,
  logs_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  published_post_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_workspace_tasks_thread
  ON workspace_tasks (thread_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS workspace_artifacts (
  artifact_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  filename TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  unified_diff TEXT,
  summary TEXT NOT NULL DEFAULT '',
  change_kind TEXT CHECK (change_kind IS NULL OR change_kind IN ('added', 'modified', 'deleted')),
  base_sha256 TEXT,
  next_sha256 TEXT,
  base_content TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_workspace_artifacts_task
  ON workspace_artifacts (task_id);

CREATE TABLE IF NOT EXISTS workspace_task_reviews (
  review_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1,
  delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (delegation_depth = 1),
  reviewer_bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  triggered_by TEXT NOT NULL CHECK (triggered_by IN ('auto_handoff', 'manual_handoff', 'dual_mention')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'stopped')),
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('approved', 'changes_requested', 'comment')),
  summary TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  job_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_workspace_task_reviews_task
  ON workspace_task_reviews (task_id, created_at ASC);

CREATE TABLE IF NOT EXISTS cloud_llm_providers (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai_compatible', 'anthropic_messages')),
  base_url TEXT NOT NULL,
  default_model TEXT NOT NULL,
  api_key TEXT,
  is_builtin_template BOOLEAN NOT NULL DEFAULT FALSE,
  created_by_actor_id TEXT REFERENCES platform_actors(actor_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS runner_bot_jobs (
  job_id TEXT PRIMARY KEY,
  job_kind TEXT NOT NULL DEFAULT 'execute' CHECK (job_kind IN ('execute', 'apply_changes', 'rollback_changes')),
  task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
  bot_message_id TEXT REFERENCES im_messages(message_id) ON DELETE CASCADE,
  target_comment_post_id TEXT REFERENCES social_posts(post_id) ON DELETE CASCADE,
  parent_comment_id TEXT REFERENCES social_comments(comment_id) ON DELETE SET NULL,
  bot_actor_id TEXT NOT NULL REFERENCES platform_actors(actor_id),
  bot_handle TEXT NOT NULL,
  oar_runtime_family TEXT NOT NULL CHECK (oar_runtime_family IN ('antigravity', 'claude', 'codex')),
  permission_profile TEXT NOT NULL DEFAULT 'managed_workspace' CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
  prompt TEXT NOT NULL,
  source_project_dir TEXT,
  target_attempt_id TEXT,
  expected_diff_sha256 TEXT,
  patch_manifest_json JSONB,
  input_files_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  delegation_depth INTEGER NOT NULL DEFAULT 0 CHECK (delegation_depth IN (0, 1)),
  review_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'running', 'stop_requested', 'stopped', 'completed', 'failed')),
  claimed_by_device_id TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_runner_bot_jobs_status
  ON runner_bot_jobs (status, created_at ASC);

-- ─── 5. Task-Scoped Short-Lived Data-Plane Grants (Hash-Only Storage) ───────

CREATE TABLE IF NOT EXISTS platform_task_scoped_grants (
  grant_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES runner_bot_jobs(job_id) ON DELETE CASCADE,
  task_id TEXT REFERENCES workspace_tasks(task_id) ON DELETE CASCADE,
  thread_id TEXT REFERENCES im_threads(thread_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  permission_profile TEXT NOT NULL CHECK (permission_profile IN ('read_only_probe', 'managed_workspace')),
  allowed_upload_ids_json JSONB NOT NULL DEFAULT '[]'::JSONB,
  token_sha256 TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pg_platform_task_scoped_grants_job
  ON platform_task_scoped_grants (job_id);
CREATE INDEX IF NOT EXISTS idx_pg_platform_task_scoped_grants_hash
  ON platform_task_scoped_grants (token_sha256);

-- ─── 6. Non-Recursive SECURITY DEFINER RLS Helpers (Fixed search_path) ──────

CREATE OR REPLACE FUNCTION app_current_actor_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(
    BTRIM(
      COALESCE(
        NULLIF(current_setting('app.actor_id', true), ''),
        current_setting('app.principal_id', true)
      )
    ),
    ''
  );
$$;

CREATE OR REPLACE FUNCTION app_current_device_id()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT NULLIF(BTRIM(current_setting('app.device_id', true)), '');
$$;

CREATE OR REPLACE FUNCTION app_is_im_thread_member(target_thread_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_actor_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM im_members m
      WHERE m.thread_id = target_thread_id
        AND m.actor_id = app_current_actor_id()
    );
$$;

CREATE OR REPLACE FUNCTION app_can_read_im_thread(target_thread_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_actor_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM im_threads t
      WHERE t.thread_id = target_thread_id
        AND (
          (t.is_public = TRUE AND t.is_saved_messages = FALSE)
          OR t.created_by_actor_id = app_current_actor_id()
          OR EXISTS (
            SELECT 1
            FROM im_members m
            WHERE m.thread_id = t.thread_id
              AND m.actor_id = app_current_actor_id()
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION app_can_write_im_thread(target_thread_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_actor_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM im_threads t
      WHERE t.thread_id = target_thread_id
        AND (
          t.created_by_actor_id = app_current_actor_id()
          OR EXISTS (
            SELECT 1
            FROM im_members m
            WHERE m.thread_id = t.thread_id
              AND m.actor_id = app_current_actor_id()
          )
        )
    );
$$;

CREATE OR REPLACE FUNCTION app_can_access_workspace_task(target_task_id TEXT)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT app_current_actor_id() IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM workspace_tasks wt
      WHERE wt.task_id = target_task_id
        AND (
          wt.requested_by_actor_id = app_current_actor_id()
          OR wt.assigned_bot_actor_id = app_current_actor_id()
          OR (wt.thread_id IS NOT NULL AND app_can_write_im_thread(wt.thread_id))
        )
    );
$$;

GRANT EXECUTE ON FUNCTION app_current_actor_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_current_device_id() TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_is_im_thread_member(TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_read_im_thread(TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_write_im_thread(TEXT) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_can_access_workspace_task(TEXT) TO PUBLIC;

-- ─── 7. FORCE ROW LEVEL SECURITY + Complete USING & WITH CHECK Policies ─────

ALTER TABLE im_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE im_threads FORCE ROW LEVEL SECURITY;
ALTER TABLE im_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE im_members FORCE ROW LEVEL SECURITY;
ALTER TABLE im_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE im_messages FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_uploads FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_tasks FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_artifacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_artifacts FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_task_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_task_reviews FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_task_scoped_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_task_scoped_grants FORCE ROW LEVEL SECURITY;

-- im_threads policies
DROP POLICY IF EXISTS im_threads_select_policy ON im_threads;
DROP POLICY IF EXISTS im_threads_insert_policy ON im_threads;
DROP POLICY IF EXISTS im_threads_update_policy ON im_threads;
DROP POLICY IF EXISTS im_threads_delete_policy ON im_threads;

CREATE POLICY im_threads_select_policy ON im_threads
  FOR SELECT
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      (is_public = TRUE AND is_saved_messages = FALSE)
      OR created_by_actor_id = app_current_actor_id()
      OR app_is_im_thread_member(thread_id)
    )
  );

CREATE POLICY im_threads_insert_policy ON im_threads
  FOR INSERT
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND created_by_actor_id = app_current_actor_id()
  );

CREATE POLICY im_threads_update_policy ON im_threads
  FOR UPDATE
  USING (app_can_write_im_thread(thread_id))
  WITH CHECK (app_can_write_im_thread(thread_id));

CREATE POLICY im_threads_delete_policy ON im_threads
  FOR DELETE
  USING (
    app_current_actor_id() IS NOT NULL
    AND created_by_actor_id = app_current_actor_id()
  );

-- im_members policies
DROP POLICY IF EXISTS im_members_select_policy ON im_members;
DROP POLICY IF EXISTS im_members_insert_policy ON im_members;
DROP POLICY IF EXISTS im_members_update_policy ON im_members;
DROP POLICY IF EXISTS im_members_delete_policy ON im_members;

CREATE POLICY im_members_select_policy ON im_members
  FOR SELECT
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      actor_id = app_current_actor_id()
      OR app_can_read_im_thread(thread_id)
    )
  );

CREATE POLICY im_members_insert_policy ON im_members
  FOR INSERT
  WITH CHECK (app_can_write_im_thread(thread_id));

CREATE POLICY im_members_update_policy ON im_members
  FOR UPDATE
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      actor_id = app_current_actor_id()
      OR app_can_write_im_thread(thread_id)
    )
  )
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND (
      actor_id = app_current_actor_id()
      OR app_can_write_im_thread(thread_id)
    )
  );

CREATE POLICY im_members_delete_policy ON im_members
  FOR DELETE
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      actor_id = app_current_actor_id()
      OR app_can_write_im_thread(thread_id)
    )
  );

-- im_messages policies
DROP POLICY IF EXISTS im_messages_select_policy ON im_messages;
DROP POLICY IF EXISTS im_messages_insert_policy ON im_messages;
DROP POLICY IF EXISTS im_messages_update_policy ON im_messages;
DROP POLICY IF EXISTS im_messages_delete_policy ON im_messages;

CREATE POLICY im_messages_select_policy ON im_messages
  FOR SELECT
  USING (app_can_read_im_thread(thread_id));

CREATE POLICY im_messages_insert_policy ON im_messages
  FOR INSERT
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND sender_actor_id = app_current_actor_id()
    AND app_can_write_im_thread(thread_id)
  );

CREATE POLICY im_messages_update_policy ON im_messages
  FOR UPDATE
  USING (
    app_current_actor_id() IS NOT NULL
    AND sender_actor_id = app_current_actor_id()
    AND app_can_write_im_thread(thread_id)
  )
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND sender_actor_id = app_current_actor_id()
    AND app_can_write_im_thread(thread_id)
  );

CREATE POLICY im_messages_delete_policy ON im_messages
  FOR DELETE
  USING (
    app_current_actor_id() IS NOT NULL
    AND sender_actor_id = app_current_actor_id()
    AND app_can_write_im_thread(thread_id)
  );

-- platform_uploads policies
DROP POLICY IF EXISTS platform_uploads_select_policy ON platform_uploads;
DROP POLICY IF EXISTS platform_uploads_insert_policy ON platform_uploads;
DROP POLICY IF EXISTS platform_uploads_update_policy ON platform_uploads;
DROP POLICY IF EXISTS platform_uploads_delete_policy ON platform_uploads;

CREATE POLICY platform_uploads_select_policy ON platform_uploads
  FOR SELECT
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      uploader_actor_id = app_current_actor_id()
      OR (thread_id IS NOT NULL AND app_can_read_im_thread(thread_id))
    )
  );

CREATE POLICY platform_uploads_insert_policy ON platform_uploads
  FOR INSERT
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND uploader_actor_id = app_current_actor_id()
    AND (thread_id IS NULL OR app_can_write_im_thread(thread_id))
  );

CREATE POLICY platform_uploads_update_policy ON platform_uploads
  FOR UPDATE
  USING (
    app_current_actor_id() IS NOT NULL
    AND uploader_actor_id = app_current_actor_id()
  )
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND uploader_actor_id = app_current_actor_id()
    AND (thread_id IS NULL OR app_can_write_im_thread(thread_id))
  );

CREATE POLICY platform_uploads_delete_policy ON platform_uploads
  FOR DELETE
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      uploader_actor_id = app_current_actor_id()
      OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
    )
  );

-- workspace_tasks policies
DROP POLICY IF EXISTS workspace_tasks_select_policy ON workspace_tasks;
DROP POLICY IF EXISTS workspace_tasks_insert_policy ON workspace_tasks;
DROP POLICY IF EXISTS workspace_tasks_update_policy ON workspace_tasks;
DROP POLICY IF EXISTS workspace_tasks_delete_policy ON workspace_tasks;

CREATE POLICY workspace_tasks_select_policy ON workspace_tasks
  FOR SELECT
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      requested_by_actor_id = app_current_actor_id()
      OR assigned_bot_actor_id = app_current_actor_id()
      OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
    )
  );

CREATE POLICY workspace_tasks_insert_policy ON workspace_tasks
  FOR INSERT
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND requested_by_actor_id = app_current_actor_id()
    AND (thread_id IS NULL OR app_can_write_im_thread(thread_id))
  );

CREATE POLICY workspace_tasks_update_policy ON workspace_tasks
  FOR UPDATE
  USING (app_can_access_workspace_task(task_id))
  WITH CHECK (app_can_access_workspace_task(task_id));

CREATE POLICY workspace_tasks_delete_policy ON workspace_tasks
  FOR DELETE
  USING (
    app_current_actor_id() IS NOT NULL
    AND requested_by_actor_id = app_current_actor_id()
  );

-- workspace_artifacts policies
DROP POLICY IF EXISTS workspace_artifacts_select_policy ON workspace_artifacts;
DROP POLICY IF EXISTS workspace_artifacts_insert_policy ON workspace_artifacts;
DROP POLICY IF EXISTS workspace_artifacts_update_policy ON workspace_artifacts;
DROP POLICY IF EXISTS workspace_artifacts_delete_policy ON workspace_artifacts;

CREATE POLICY workspace_artifacts_select_policy ON workspace_artifacts
  FOR SELECT
  USING (app_can_access_workspace_task(task_id));

CREATE POLICY workspace_artifacts_insert_policy ON workspace_artifacts
  FOR INSERT
  WITH CHECK (app_can_access_workspace_task(task_id));

CREATE POLICY workspace_artifacts_update_policy ON workspace_artifacts
  FOR UPDATE
  USING (app_can_access_workspace_task(task_id))
  WITH CHECK (app_can_access_workspace_task(task_id));

CREATE POLICY workspace_artifacts_delete_policy ON workspace_artifacts
  FOR DELETE
  USING (app_can_access_workspace_task(task_id));

-- workspace_task_reviews policies
DROP POLICY IF EXISTS workspace_task_reviews_select_policy ON workspace_task_reviews;
DROP POLICY IF EXISTS workspace_task_reviews_insert_policy ON workspace_task_reviews;
DROP POLICY IF EXISTS workspace_task_reviews_update_policy ON workspace_task_reviews;
DROP POLICY IF EXISTS workspace_task_reviews_delete_policy ON workspace_task_reviews;

CREATE POLICY workspace_task_reviews_select_policy ON workspace_task_reviews
  FOR SELECT
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      reviewer_bot_actor_id = app_current_actor_id()
      OR app_can_access_workspace_task(task_id)
    )
  );

CREATE POLICY workspace_task_reviews_insert_policy ON workspace_task_reviews
  FOR INSERT
  WITH CHECK (app_can_access_workspace_task(task_id));

CREATE POLICY workspace_task_reviews_update_policy ON workspace_task_reviews
  FOR UPDATE
  USING (
    app_current_actor_id() IS NOT NULL
    AND (
      reviewer_bot_actor_id = app_current_actor_id()
      OR app_can_access_workspace_task(task_id)
    )
  )
  WITH CHECK (
    app_current_actor_id() IS NOT NULL
    AND (
      reviewer_bot_actor_id = app_current_actor_id()
      OR app_can_access_workspace_task(task_id)
    )
  );

CREATE POLICY workspace_task_reviews_delete_policy ON workspace_task_reviews
  FOR DELETE
  USING (app_can_access_workspace_task(task_id));

-- platform_task_scoped_grants policies (zero-row default after RESET ALL)
DROP POLICY IF EXISTS platform_task_scoped_grants_select_policy ON platform_task_scoped_grants;
DROP POLICY IF EXISTS platform_task_scoped_grants_insert_policy ON platform_task_scoped_grants;
DROP POLICY IF EXISTS platform_task_scoped_grants_update_policy ON platform_task_scoped_grants;
DROP POLICY IF EXISTS platform_task_scoped_grants_delete_policy ON platform_task_scoped_grants;

CREATE POLICY platform_task_scoped_grants_select_policy ON platform_task_scoped_grants
  FOR SELECT
  USING (
    (app_current_device_id() IS NOT NULL AND device_id = app_current_device_id())
    OR (
      app_current_actor_id() IS NOT NULL
      AND (
        (task_id IS NOT NULL AND app_can_access_workspace_task(task_id))
        OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
      )
    )
  );

CREATE POLICY platform_task_scoped_grants_insert_policy ON platform_task_scoped_grants
  FOR INSERT
  WITH CHECK (
    (app_current_device_id() IS NOT NULL AND device_id = app_current_device_id())
    OR (
      app_current_actor_id() IS NOT NULL
      AND (
        (task_id IS NOT NULL AND app_can_access_workspace_task(task_id))
        OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
      )
    )
  );

CREATE POLICY platform_task_scoped_grants_update_policy ON platform_task_scoped_grants
  FOR UPDATE
  USING (
    (app_current_device_id() IS NOT NULL AND device_id = app_current_device_id())
    OR (
      app_current_actor_id() IS NOT NULL
      AND (
        (task_id IS NOT NULL AND app_can_access_workspace_task(task_id))
        OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
      )
    )
  )
  WITH CHECK (
    (app_current_device_id() IS NOT NULL AND device_id = app_current_device_id())
    OR (
      app_current_actor_id() IS NOT NULL
      AND (
        (task_id IS NOT NULL AND app_can_access_workspace_task(task_id))
        OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
      )
    )
  );

CREATE POLICY platform_task_scoped_grants_delete_policy ON platform_task_scoped_grants
  FOR DELETE
  USING (
    (app_current_device_id() IS NOT NULL AND device_id = app_current_device_id())
    OR (
      app_current_actor_id() IS NOT NULL
      AND (
        (task_id IS NOT NULL AND app_can_access_workspace_task(task_id))
        OR (thread_id IS NOT NULL AND app_can_write_im_thread(thread_id))
      )
    )
  );

-- ─── 8. Non-Superuser Application Role DML Grants (`botcamp_app`) ───────────

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'botcamp_app') THEN
    GRANT USAGE ON SCHEMA public TO botcamp_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO botcamp_app;
  END IF;
END
$$;
