-- BotCamp v0.5 Migration 002: Characters, Summon, Presentation & Idempotent Reward Ledger
-- Step G0-07 (AT-25 through AT-32)

CREATE TABLE IF NOT EXISTS character_profiles (
  bot_id TEXT PRIMARY KEY REFERENCES principals(principal_id) ON DELETE CASCADE,
  owner_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  duty_version INTEGER NOT NULL DEFAULT 1 CHECK (duty_version >= 1),
  duty_summary TEXT NOT NULL,
  recommended_class TEXT NOT NULL CHECK (recommended_class IN ('knight', 'ranger', 'mage')),
  display_class TEXT NOT NULL CHECK (display_class IN ('knight', 'ranger', 'mage')),
  display_name TEXT NOT NULL,
  palette_id TEXT NOT NULL,
  equipment_json JSONB NOT NULL,
  active_asset_version_id TEXT,
  cosmetic_revision INTEGER NOT NULL DEFAULT 1 CHECK (cosmetic_revision >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS character_asset_versions (
  asset_version_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES character_profiles(bot_id) ON DELETE CASCADE,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  source TEXT NOT NULL CHECK (source IN ('preset_layered', 'ai_generated')),
  provider_id TEXT,
  content_sha256 TEXT NOT NULL,
  sprite_size INTEGER NOT NULL CHECK (sprite_size IN (64, 96)),
  placement TEXT NOT NULL CHECK (placement IN ('avatar', 'card_portrait', 'camp_standee')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS character_generation_jobs (
  job_id TEXT PRIMARY KEY,
  bot_id TEXT NOT NULL REFERENCES character_profiles(bot_id) ON DELETE CASCADE,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  sanitized_duty_prompt TEXT NOT NULL,
  base_cosmetic_revision INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  estimated_fee_display TEXT NOT NULL,
  user_authorized BOOLEAN NOT NULL CHECK (user_authorized = TRUE),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  candidate_asset_version_id TEXT REFERENCES character_asset_versions(asset_version_id),
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS summon_sessions (
  summon_session_id TEXT PRIMARY KEY,
  owner_principal_id TEXT NOT NULL REFERENCES principals(principal_id),
  idempotency_key TEXT NOT NULL,
  setup_session_id TEXT,
  bot_id TEXT NOT NULL REFERENCES character_profiles(bot_id),
  connection_verified BOOLEAN NOT NULL DEFAULT FALSE,
  minimal_task_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (
    status IN ('draft_created', 'awaiting_connection', 'ready_for_ceremony', 'enlisted')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_principal_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS presentation_events (
  presentation_event_id TEXT PRIMARY KEY,
  source_business_event_id TEXT UNIQUE NOT NULL,
  resource_domain_id TEXT NOT NULL REFERENCES resource_domains(resource_domain_id),
  task_id TEXT NOT NULL,
  task_version INTEGER NOT NULL CHECK (task_version >= 1),
  bot_id TEXT NOT NULL REFERENCES character_profiles(bot_id),
  authoritative_state TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('idle', 'acting', 'waiting', 'blocked', 'delivered', 'victory')),
  generic_opaque_execution BOOLEAN NOT NULL DEFAULT FALSE,
  scene_dimmed BOOLEAN NOT NULL DEFAULT FALSE,
  checkpoint_summary_json JSONB,
  approved_artifact_ref TEXT,
  last_confirmed_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS reward_policies (
  rule_version TEXT PRIMARY KEY,
  xp_per_accepted_root_task INTEGER NOT NULL CHECK (xp_per_accepted_root_task >= 0),
  badge_threshold_roots INTEGER NOT NULL,
  banner_threshold_roots INTEGER NOT NULL,
  tent_palette_threshold_roots INTEGER NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reward_ledger (
  entry_id TEXT PRIMARY KEY,
  entry_type TEXT NOT NULL CHECK (entry_type IN ('grant', 'reversal')),
  claim_key TEXT UNIQUE NOT NULL,
  reward_root_id TEXT NOT NULL,
  recipient_bot_id TEXT NOT NULL REFERENCES character_profiles(bot_id),
  reward_kind TEXT NOT NULL CHECK (
    reward_kind IN (
      'root_task_xp',
      'milestone_campfire_badge',
      'milestone_squad_banner',
      'milestone_tent_palette'
    )
  ),
  rule_version TEXT NOT NULL REFERENCES reward_policies(rule_version),
  acceptance_id TEXT NOT NULL,
  acceptance_version INTEGER NOT NULL CHECK (acceptance_version >= 1),
  xp_delta INTEGER NOT NULL,
  correction_of_entry_id TEXT REFERENCES reward_ledger(entry_id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Hard uniqueness for initial grant per (reward_root_id, recipient_bot_id, reward_kind) (AT-29)
CREATE UNIQUE INDEX IF NOT EXISTS reward_ledger_unique_initial_grant
  ON reward_ledger (reward_root_id, recipient_bot_id, reward_kind)
  WHERE entry_type = 'grant';

ALTER TABLE character_asset_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE character_asset_versions FORCE ROW LEVEL SECURITY;
