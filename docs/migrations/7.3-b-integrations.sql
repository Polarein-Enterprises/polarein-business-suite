-- 7.3 build plan, phase B. Applied 15 Dec 2026. Keys and connections (Settings > Organisation > Integrations).
-- Secrets are sealed with src/server/secret-box.ts (AES-256-GCM from APP_SECRET), the same as the SMTP password. Never returned to the browser.
begin;

-- Workspace-level keys and app credentials: one row per provider.
create table if not exists integration_credentials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  provider text not null,
  public_config jsonb not null default '{}'::jsonb,   -- non-secret: client id, region, model, from address, enabled flags
  secret_sealed text,                                  -- JSON of secret fields, sealed; null until the admin fills them in
  secret_hint text,                                    -- last 4 characters, for "ends in ...abcd"
  status text not null default 'empty',
  last_tested_at timestamptz,
  last_test_ok boolean,
  last_test_error text,                                -- plain language
  updated_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint integration_credentials_provider check (provider in ('anthropic','deepgram','sarvam','google','zoom','microsoft','email','voice_embed','storage','jitsi')),
  constraint integration_credentials_status check (status in ('empty','saved','ok','failed')),
  unique (workspace_id, provider)
);

-- Per-person OAuth grants (Google today; Zoom and Teams use one organisation-wide server-to-server app, so no rows).
create table if not exists user_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,
  account_email text,
  scopes text[] not null default '{}',
  access_sealed text,
  refresh_sealed text,
  expires_at timestamptz,
  status text not null default 'connected',
  last_error text,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_connections_provider check (provider in ('google','zoom','microsoft')),
  constraint user_connections_status check (status in ('connected','expired','revoked','error')),
  unique (user_id, provider)
);
create index if not exists user_connections_ws on user_connections (workspace_id, provider);

commit;
